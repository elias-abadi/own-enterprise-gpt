/** A model to choose. ref is what the server needs to find it again. */
export type Model = {
  ref: string;
  id: string;
  /** Estimated tokens that fit into a question. Missing if the server does not say, then nothing is blocked. */
  budget?: number;
  /** false only if the model certainly cannot see images. */
  images?: boolean;
};
/** budget and images apply to models without details of their own. models is missing while the list is loading. */
export type Connection = { id: string; name: string; label: string; removable: boolean; models?: Model[]; problem?: string } & Pick<Model, "budget" | "images">;
export type Models = { connections: Connection[]; local: Model[] };

/** Shows every list as soon as it arrives. Until then, the previous one stays visible. */
export async function loadModels(update: (change: (old?: Models) => Models) => void) {
  const response = await fetch("/api/models").catch(() => undefined);
  if (!response?.ok) return update((old) => old ?? { connections: [], local: [] });
  const next: Models = await response.json();
  update((old) => ({ ...next, connections: next.connections.map((c) => ({ ...old?.connections.find(({ id }) => id === c.id), ...c })) }));
  await Promise.all(next.connections.map(async ({ id }) => {
    const list = await fetch(`/api/models/${id}`).then((r) => r.json()).catch(() => ({ models: [], problem: "Not reachable right now." }));
    update((old) => ({ local: old?.local ?? [], connections: (old?.connections ?? []).map((c) => (c.id === id ? { ...c, problem: undefined, ...list } : c)) }));
  }));
}

/** What is known about the chosen model. Many servers do not list theirs or do not say what they can do. */
export function findDetails(ref: string, connections: Connection[] = [], local: Model[] = []): Pick<Model, "budget" | "images"> | undefined {
  const connection = connections.find((c) => c.id === connectionOf(ref));
  return local.find((m) => m.ref === ref) ?? connection?.models?.find((m) => m.ref === ref) ?? connection;
}

/** Addresses for the most common programs and providers. Every other server with an OpenAI-compatible API works too. */
export const PRESETS = [
  { name: "LM Studio", url: "http://127.0.0.1:1234/v1" },
  { name: "Ollama", url: "http://127.0.0.1:11434/v1" },
  { name: "Mistral", url: "https://api.mistral.ai/v1" },
  { name: "OpenAI", url: "https://api.openai.com/v1" },
  { name: "Anthropic", url: "https://api.anthropic.com/v1" },
  { name: "Google Gemini", url: "https://generativelanguage.googleapis.com/v1beta/openai" },
  { name: "OpenRouter", url: "https://openrouter.ai/api/v1" },
];

/** Returns what went wrong, or nothing. */
export async function addConnection(connection: { name: string; url: string; key: string }): Promise<string | undefined> {
  const response = await fetch("/api/connections", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(connection),
  }).catch(() => undefined);
  if (!response) return "The app is not available right now.";
  return response.ok ? undefined : response.text();
}

export const removeConnection = (id: string) => fetch(`/api/connections/${id}`, { method: "DELETE" }).then((r) => r.ok || r.status === 404, () => false);

const fromApi = /^api:([\da-f-]{36}):(.+)$/s;
export const isDownload = (ref: string) => ref.startsWith("download:");
export const nameOf = (ref: string) => ref.match(fromApi)?.[2] ?? ref.replace(/^download:/, "");
/** Models from .env have no connection in their name. */
export const connectionOf = (ref: string) => (isDownload(ref) ? undefined : (ref.match(fromApi)?.[1] ?? "default"));
