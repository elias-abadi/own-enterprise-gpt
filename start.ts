import { runGGUF } from "./server/gguf.ts";
import { startLMStudio } from "./server/modelServer.ts";
import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

// Starts everything the app needs: `npm start`. Whatever is already running stays untouched.

if (!existsSync(".env")) {
  copyFileSync(".env.example", ".env");
  console.log("Created .env with the example settings.");
}
process.loadEnvFile();
const { MODEL_URL = "", MODEL_NAME = "", MODEL_CONTEXT = "", SEARCH_MODEL, SEARCH_MODEL_URL, WEB_SEARCH_URL, WEB_SEARCH_START, PORT = "3000" } = process.env;

const isUp = (url: string) => fetch(url, { signal: AbortSignal.timeout(3000) }).then(() => true, () => false);
const address = `http://127.0.0.1:${PORT}`;

if (await isUp(address)) {
  console.log(`Something is already running at ${address}. Stop it first or change PORT in the .env file.`);
  process.exit(1);
}

/** Loads the models in LM Studio. A model on another server or in another program is started there. */
async function startModels() {
  if (!MODEL_URL || !startLMStudio(new URL(MODEL_URL), process.env.LM_STUDIO_AUTOSTART)) return;
  const own = join(homedir(), ".lmstudio", "bin", process.platform === "win32" ? "lms.exe" : "lms");
  if (!existsSync(own)) {
    if (!(await isUp(MODEL_URL))) console.log(`No model at ${MODEL_URL}. Start your model program, then the chat will answer.`);
    return;
  }
  const lms = (...args: string[]) => execFileSync(own, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  try {
    if (!(await isUp(MODEL_URL))) lms("server", "start", "--port", new URL(MODEL_URL).port);
    const loaded = lms("ps");
    const load = (name: string, ...options: string[]) => {
      if (loaded.includes(name)) return;
      console.log(`Loading model: ${name}`);
      lms("load", name, "-y", ...options);
    };
    if (MODEL_NAME) load(MODEL_NAME, ...(MODEL_CONTEXT ? ["--context-length", MODEL_CONTEXT] : []));
    if (process.env.KNOWLEDGE_DIR && SEARCH_MODEL && !SEARCH_MODEL_URL) load(SEARCH_MODEL);
  } catch (error) {
    console.log(`LM Studio reports a problem: ${(error as { stderr?: string }).stderr?.trim() || (error as Error).message}`);
    console.log("Check that the models named in .env are downloaded in LM Studio.");
  }
}

/** Starts the search service with the command from .env. Ctrl+C stops both. */
async function startWebSearch() {
  if (!WEB_SEARCH_URL || !WEB_SEARCH_START || (await isUp(WEB_SEARCH_URL))) return;
  const service = spawn(WEB_SEARCH_START, { shell: true, stdio: "ignore" });
  for (let i = 0; i < 40 && service.exitCode === null; i++) {
    if (await isUp(WEB_SEARCH_URL)) return;
    await wait(500);
  }
  console.log("The search service does not start. Everything else works anyway.");
}

const file = process.argv[2] || process.env.MODEL_FILE;
if (file) {
  console.log("Loading local GGUF…");
  const runtime = await runGGUF(file, process.env.LLAMA_SERVER || undefined, Number(MODEL_CONTEXT) || 8192);
  // The chosen file is a text model. Never reuse an unrelated embedding or vision configuration.
  Object.assign(process.env, runtime.env, { MODEL_IMAGES: "false", SEARCH_MODEL: "" });
} else {
  if (MODEL_NAME) await startModels();
}
await startWebSearch();
await import("./server/index.ts");
