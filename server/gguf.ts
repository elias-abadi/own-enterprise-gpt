import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:net";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

/**
 * Ollama keeps its graphics support in a subfolder that llama-server does not search by itself.
 * Vulkan covers NVIDIA, AMD and Intel. Without a suitable card llama.cpp uses the processor.
 */
export function withGraphics(executable: string, env = process.env): NodeJS.ProcessEnv {
  const backend = join(dirname(executable), "vulkan", "ggml-vulkan.dll");
  return !env.GGML_BACKEND_PATH && existsSync(backend) ? { ...env, GGML_BACKEND_PATH: backend } : env;
}

/**
 * Start a private llama.cpp worker for one local file. No model downloads or saved settings.
 * With context 0, llama.cpp picks the largest one that fits into the memory of the graphics card.
 */
export async function runGGUF(file: string, executable = "llama-server", context = 8192, options: string[] = []) {
  if (!Number.isSafeInteger(context) || context < 0) throw new Error("MODEL_CONTEXT must not be negative.");
  const path = resolve(file);
  if (!/\.gguf$/i.test(path) || !(await stat(path).catch(() => undefined))?.isFile()) {
    throw new Error("Choose an existing GGUF file.");
  }
  const socket = createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const address = socket.address();
  socket.close();
  if (!address || typeof address === "string") throw new Error("No local port available.");

  const url = "http://127.0.0.1:" + address.port;
  const key = randomUUID();
  const model = basename(path).slice(0, -5).replaceAll(",", "-") || "local";
  const worker = spawn(executable, [
    "--model", path, "--alias", model, "--host", "127.0.0.1", "--port", String(address.port),
    "--api-key", key, ...(context ? ["--ctx-size", String(context)] : ["--fit-ctx", "8192"]), "--parallel", "1",
    "--no-webui", "--no-mmproj", "--offline", ...options,
  ], { env: withGraphics(executable), windowsHide: true, stdio: ["ignore", "ignore", "inherit"] });

  const alive = () => worker.exitCode === null && worker.signalCode === null && !worker.killed;
  const stop = async () => {
    if (!alive() || !worker.pid) return;
    const closed = once(worker, "close");
    worker.kill();
    await closed;
  };
  const onExit = () => { if (alive()) worker.kill(); };
  process.once("exit", onExit);
  worker.once("close", () => process.off("exit", onExit));
  let failure: Error | undefined;
  worker.once("error", (error) => { failure = error; });
  try {
    const deadline = Date.now() + 180_000;
    while (Date.now() < deadline) {
      if (failure) throw new Error("Could not start llama-server. Check LLAMA_SERVER.", { cause: failure });
      if (worker.exitCode !== null || worker.signalCode) throw new Error("llama-server stopped while loading the model.");
      const ready = await fetch(url + "/health", { redirect: "error", signal: AbortSignal.timeout(1000) })
        .then((r) => r.ok, () => false);
      if (ready) {
        worker.unref();
        const props: any = await fetch(url + "/props", { headers: { authorization: "Bearer " + key } }).then((r) => r.json()).catch(() => undefined);
        context = props?.default_generation_settings?.n_ctx || context;
        return { stop, alive, context, env: { LOCAL_GGUF_ACTIVE: "true", MODEL_URL: url + "/v1", MODEL_KEY: key, MODEL_NAME: model, MODEL_CONTEXT: String(context) } };
      }
      await wait(300);
    }
    throw new Error("The model did not load within three minutes.");
  } catch (error) {
    await stop();
    throw error;
  }
}
