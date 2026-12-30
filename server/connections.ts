import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import OpenAI from "openai";
import { db } from "./db.ts";
import { hasKnowledge } from "./knowledge.ts";
import { installedModels } from "./local.ts";
import { isPrivateHost, serverLabel } from "./modelServer.ts";

// Every model server and cloud provider that speaks the OpenAI format. All of them can be used side by side.
// The keys stay on the server: the browser only learns the name and the host.

type Connection = { id: string; name: string; url: string; key: string };

/** What a model can do. undefined means unknown, and then nothing is blocked: the model itself decides. */
export type Abilities = { context?: number; images?: boolean; tools?: boolean };

const sql = {
  list: db.prepare("SELECT id, name, url, key FROM connections ORDER BY name COLLATE NOCASE"),
  add: db.prepare("INSERT INTO connections (id, name, url, key) VALUES (?, ?, ?, ?)"),
  remove: db.prepare("DELETE FROM connections WHERE id = ?"),
};

/** The connection from .env. Its models keep their plain names, so that existing settings stay valid. */
const { MODEL_URL, MODEL_KEY = "", MODEL_CONTEXT, MODEL_IMAGES, MODEL_TOOLS } = process.env;
if (MODEL_URL && !URL.canParse(MODEL_URL)) throw new Error("MODEL_URL in .env is not a valid address.");
const configured: Connection | undefined = MODEL_URL ? { id: "default", name: "Model server", url: MODEL_URL, key: MODEL_KEY } : undefined;
/** Whoever sets something in .env knows it better than the server's own list. */
const fixed: Abilities = {
  ...(Number(MODEL_CONTEXT) > 0 && { context: Number(MODEL_CONTEXT) }),
  ...(MODEL_IMAGES && { images: MODEL_IMAGES === "true" }),
  ...(MODEL_TOOLS && { tools: MODEL_TOOLS !== "false" }),
};

const all = () => [...(configured ? [configured] : []), ...(sql.list.all() as Connection[])];
const label = ({ url }: Connection) => serverLabel(new URL(url));
/** budget and images apply to models without details of their own. */
export const listConnections = () => all().map((c) => ({ id: c.id, name: c.name, label: label(c), removable: c !== configured, ...(c === configured && toLimits(fixed)) }));
export const defaultModel = (configured && process.env.MODEL_NAME) || "";

/** The company decides which model answers. Then nobody can add a provider or switch, not even past the interface. */
export const isLocked = process.env.MODEL_LOCKED === "true";
if (isLocked && !defaultModel) throw new Error("MODEL_LOCKED in .env needs MODEL_URL and MODEL_NAME.");

export const isModelId = (id: unknown): id is string => typeof id === "string" && id.length <= 512 && !!id.trim() && !/[\x00-\x1f\x7f]/.test(id);

/** Models of added connections are called api:<connection>:<model>. */
const toRef = (connection: Connection, id: string) => (connection === configured ? id : `api:${connection.id}:${id}`);

/** Remembered from the last list, so that a question does not have to ask for it again. */
const known = new Map<string, Abilities>();

/** Finds the connection for a chosen model. undefined if it was removed. */
export function findModel(ref: string) {
  const [, id, name] = ref.match(/^api:([\da-f-]{36}):(.+)$/s) ?? [];
  // Never fall back to another server: the chat would end up in the wrong place.
  const connection = id ? all().find((c) => c.id === id) : ref.startsWith("api:") ? undefined : configured;
  if (!connection) return;
  return { client: toClient(connection), model: name ?? ref, abilities: { ...known.get(ref), ...(connection === configured && fixed) } as Abilities };
}

/** Some servers only reveal this once a question with tools fails. */
export const rememberNoTools = (ref: string) => void known.set(ref, { ...known.get(ref), tools: false });

export function toClient({ url, key }: Pick<Connection, "url" | "key">) {
  // Local models need no key, but the package insists on a value. A redirect could carry the chat to another address.
  return new OpenAI({ baseURL: url, apiKey: key || "local", maxRetries: 0, fetchOptions: { redirect: "error" } });
}

class ListError extends Error {
  status: number;
  constructor(status: number) {
    super(`HTTP ${status}`);
    this.status = status;
  }
}

async function getJson(url: string, key: string, timeout: number): Promise<any> {
  // Anthropic lists its models only with headers of its own.
  const isAnthropic = new URL(url).hostname === "api.anthropic.com";
  const headers: Record<string, string> = isAnthropic ? { "anthropic-version": "2023-06-01", "x-api-key": key } : key ? { authorization: `Bearer ${key}` } : {};
  const response = await fetch(url, { headers, redirect: "error", signal: AbortSignal.timeout(timeout) });
  if (!response.ok) throw new ListError(response.status);
  return response.json();
}

async function fetchModels(connection: Connection) {
  const base = connection.url.replace(/\/+$/, "");
  const { origin, hostname, pathname } = new URL(base);
  // LM Studio reveals what a model can do only under this address. With another path, it could belong to someone else.
  const [list, details] = await Promise.all([
    getJson(`${base}/models`, connection.key, 8000),
    isPrivateHost(hostname) && pathname === "/v1" ? getJson(`${origin}/api/v0/models`, connection.key, 2000).catch(() => undefined) : undefined,
  ]);
  const toList = (json: any): any[] => (Array.isArray(json) ? json : Array.isArray(json?.data) ? json.data : []);
  const more = new Map(toList(details).map((m) => [m?.id, m]));
  const models = new Map<string, Abilities>();
  for (const entry of toList(list)) {
    const m = { ...entry, ...more.get(entry?.id) };
    if (isModelId(m.id) && canChat(m)) models.set(m.id, toAbilities(m));
  }
  return models;
}

// Many providers mix everything into one list without saying what it is for. A missing model can still be typed in.
const OTHER = /embed|whisper|dall-e|moderation|transcribe|realtime|imagen|\btts\b|\b(sora|veo)-/i;
const canChat = (m: any) => m.type !== "embeddings" && m.capabilities?.completion_chat !== false && !OTHER.test(m.id);

/** Every provider names the same things differently: OpenRouter, Mistral, vLLM, llama.cpp and LM Studio. */
function toAbilities(m: any): Abilities {
  // Before loading, LM Studio only knows the largest possible context, not the one it will use.
  const context = m.state === "not-loaded" ? undefined : [m.loaded_context_length, m.context_length, m.max_context_length, m.max_model_len, m.meta?.n_ctx].find((n) => Number.isSafeInteger(n) && n > 0);
  const inputs = m.architecture?.input_modalities;
  const images = Array.isArray(inputs) ? inputs.includes("image") : m.type === "vlm" ? true : m.type === "llm" ? false : m.capabilities?.vision;
  const tools = Array.isArray(m.supported_parameters) ? m.supported_parameters.includes("tools") : m.capabilities?.function_calling;
  return { context, images: typeof images === "boolean" ? images : undefined, tools: typeof tools === "boolean" ? tools : undefined };
}

/** What fits into a question: some room stays free for instructions, search results and the answer. */
function toBudget({ context }: Abilities) {
  return context ? context - Math.min(hasKnowledge ? 8000 : 4000, Math.floor(context / 2)) : undefined;
}
const toLimits = (abilities: Abilities) => ({ budget: toBudget(abilities), images: abilities.images });

const problemOf = (error: unknown) => {
  const status = error instanceof ListError ? error.status : undefined;
  if (status === 401 || status === 403) return "The key was not accepted.";
  return status ? `The server answered with an error (${status}).` : "Not reachable right now.";
};

export const models = new Hono();

// Answers at once. Each connection is asked on its own, so that a slow server does not hold up the others.
models.get("/", (c) => {
  const local = installedModels().map(({ id, context }) => ({ ref: `download:${id}`, id, ...toLimits({ context, images: false }) }));
  return c.json({ connections: listConnections(), local });
});

models.get("/:connection", async (c) => {
  const connection = all().find(({ id }) => id === c.req.param("connection"));
  if (!connection) return c.text("This connection does not exist.", 404);
  try {
    const found = [...(await fetchModels(connection))].sort(([a], [b]) => a.localeCompare(b, "en"));
    return c.json({
      models: found.map(([id, detected]) => {
        const ref = toRef(connection, id);
        known.set(ref, detected);
        return { ref, id, ...toLimits({ ...detected, ...(connection === configured && fixed) }) };
      }),
    });
  } catch (error) {
    return c.json({ models: [], problem: problemOf(error) });
  }
});

export const connections = new Hono();

connections.post("/", async (c) => {
  const body: any = await c.req.json().catch(() => null);
  const text = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");
  const key = text(body?.key, 1000);
  const url = URL.parse(text(body?.url, 500));
  if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash) {
    return c.text("Enter the address of the server, for example https://api.example.com/v1.", 400);
  }
  // Without encryption, everyone on the way could read the chats and the key.
  if (url.protocol === "http:" && !isPrivateHost(url.hostname)) return c.text("Use https:// for a server on the internet.", 400);
  if (/[^\x21-\x7e]/.test(key)) return c.text("The key contains characters that do not belong there.", 400);

  const connection: Connection = { id: randomUUID(), name: text(body?.name, 60) || url.hostname, url: url.href.replace(/\/+$/, ""), key };
  try {
    await fetchModels(connection);
  } catch (error) {
    // Some servers can chat but do not list their models. Then the model ID is typed in by hand.
    if (!(error instanceof ListError && [404, 405, 501].includes(error.status))) return c.text(problemOf(error), 422);
  }
  sql.add.run(connection.id, connection.name, connection.url, connection.key);
  return c.json({ id: connection.id }, 201);
});

connections.delete("/:id", (c) => {
  const { changes } = sql.remove.run(c.req.param("id"));
  return changes ? c.body(null, 204) : c.text("This connection does not exist.", 404);
});
