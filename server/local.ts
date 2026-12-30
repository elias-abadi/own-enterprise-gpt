import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Hono } from "hono";
import { existsSync, statSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { totalmem } from "node:os";
import { join } from "node:path";
import { download, engine, installEngine } from "./download.ts";
import { runGGUF } from "./gguf.ts";

const catalog = [
  { id: "Qwen3-4B", quant: "Q4_K_M", size: 2497280256, revision: "bc640142c66e1fdd12af0bd68f40445458f3869b", hash: "7485fe6f11af29433bc51cab58009521f205840f5b4ae3a32fa7f92e8534fdf5" },
  { id: "Qwen3-1.7B", quant: "Q8_0", size: 1834426016, revision: "90862c4b9d2787eaed51d12237eafdfe7c5f6077", hash: "061b54daade076b5d3362dac252678d17da8c68f07560be70818cace6590cb1a" },
  { id: "Qwen3-0.6B", quant: "Q8_0", size: 639446688, revision: "23749fefcc72300e3a2ad315e1317431b06b590a", hash: "9465e63a22add5354d9bb4b99e90117043c7124007664907259bd16d043bb031" },
].map((item) => ({
  ...item, url: `https://huggingface.co/Qwen/${item.id}-GGUF/resolve/${item.revision}/${item.id}-${item.quant}.gguf`,
}));

const folder = join(process.env.DATA_DIR || "./data", "models");
const runtime = join(folder, "llama-b13805");
const windows = process.platform === "win32" && process.arch === "x64";
const bundled = join(runtime, "llama-server.exe");
const ollama = process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, "Programs", "Ollama", "lib", "ollama", "llama-server.exe");
const exe = process.env.LLAMA_SERVER || (ollama && existsSync(ollama) ? ollama : windows ? bundled : "llama-server");
const needsEngine = () => exe === bundled && !existsSync(exe);
const file = (id: string) => join(folder, id + ".gguf");
type Item = typeof catalog[number];
const installed = (item: Item) => statSync(file(item.id), { throwIfNoEntry: false })?.size === item.size;
/** What the model really had room for when it was last loaded. Unknown before that. */
const contexts = new Map<string, number>();
export const installedModels = () => catalog.filter(installed).map(({ id }) => ({ id, context: contexts.get(id) }));
// With little memory, a long context would push everything else on the computer aside.
const context = totalmem() >= 24e9 ? 0 : 8192;
let active: { id: string; worker: Awaited<ReturnType<typeof runGGUF>> } | undefined;
let readers = 0;
let job: { id: string; phase: string; bytes: number; total: number; controller: AbortController } | undefined;
export const local = new Hono();

local.get("/", (c) => c.json({
  models: catalog.map((item) => ({ id: item.id, size: item.size, installed: installed(item) })),
  engine: needsEngine() ? engine.size : 0,
  job: job && { id: job.id, phase: job.phase, bytes: job.bytes, total: job.total },
}));

// One worker at a time. Never unload a model while it is streaming an answer.
async function load(item: Item) {
  if (active?.id === item.id && active.worker.alive()) return toEndpoint(active.worker.env);
  if (readers) throw Error("Wait for the current answer to finish.");
  await active?.worker.stop();
  active = undefined;
  // These models think silently before every answer. People would only see a long wait.
  const worker = await runGGUF(file(item.id), exe, context, ["--reasoning", "off"]);
  contexts.set(item.id, worker.context);
  active = { id: item.id, worker };
  return toEndpoint(worker.env);
}

const toEndpoint = (env: Awaited<ReturnType<typeof runGGUF>>["env"]) => ({ url: env.MODEL_URL, key: env.MODEL_KEY, name: env.MODEL_NAME });

export async function acquire(id: string) {
  const item = catalog.find((m) => m.id === id);
  if (!item || !installed(item) || job) throw Error("Choose an installed model.");
  const ready = active?.id === id && active.worker.alive();
  if (!ready) job = { id, phase: "Loading", bytes: 0, total: 0, controller: new AbortController() };
  try {
    const env = await load(item);
    readers++;
    return { env, release() { readers--; } };
  } finally {
    if (!ready) job = undefined;
  }
}

local.post("/:action", async (c) => {
  if (c.req.header("content-type") !== "application/json") return c.body(null, 415);
  const action = c.req.param("action");
  const body = await c.req.json<{ id?: unknown }>().catch(() => null);
  const item = catalog.find((m) => m.id === body?.id);
  if (!item || process.env.LOCAL_GGUF_ACTIVE === "true") return c.body(null, 400);
  const { id } = item;
  if (action === "cancel" && job?.id === id && job.phase !== "Loading") {
    job.controller.abort();
    return c.json({});
  }
  if (job || readers) return c.json({ error: "Wait for the current task to finish." });
  const controller = new AbortController();
  const task = { id, phase: "Loading", bytes: 0, total: 0, controller };
  job = task;
  try {
    if (action === "remove") {
      if (active?.id === id) { await active.worker.stop(); active = undefined; }
      await rm(file(id), { force: true });
      return c.json({});
    }
    if (action !== "use") return c.body(null, 400);
    await mkdir(folder, { recursive: true });
    const progress = (n: number) => { task.bytes = n; };
    if (needsEngine()) {
      Object.assign(task, { phase: "Setting up llama.cpp", total: engine.size });
      await installEngine(runtime, controller.signal, progress);
    }
    task.phase = "Checking runtime";
    try {
      await promisify(execFile)(exe, ["--version"], { windowsHide: true, timeout: 10000, signal: controller.signal });
    } catch {
      return c.json({ error: "The local engine could not start. Install Ollama for Windows or set LLAMA_SERVER to a working llama-server executable. You can also add a connection." });
    }
    if (!installed(item)) {
      Object.assign(task, { phase: "Downloading", total: item.size, bytes: 0 });
      await download(item, file(id), controller.signal, progress);
    }
    controller.signal.throwIfAborted();
    task.phase = "Loading";
    await load(item);
    return c.json({ id });
  } catch (error) {
    if (controller.signal.aborted) return c.json({ cancelled: true });
    const message = (error as Error).message;
    return c.json({ error: /^(Free up|File verification|Could not start|llama-server stopped|The model did not)/.test(message)
      ? message : "Could not finish setup. Check your connection and free space, then retry." });
  } finally {
    job = undefined;
  }
});
