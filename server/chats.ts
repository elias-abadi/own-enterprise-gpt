import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { isAnswer } from "./answer.ts";
import { findAssistant } from "./assistants.ts";
import { db, owner } from "./db.ts";
import { openOriginal, type Place, removeOriginal, saveOriginal } from "./originals.ts";
import { findProject } from "./projects.ts";

// SQLite itself treats upper and lower case umlauts as different letters.
const plain = (text: unknown) => String(text ?? "").toLocaleLowerCase("en");
db.function("contains_all", { deterministic: true, varargs: true }, (words, ...texts) => {
  const all = plain(texts.join("\n"));
  return plain(words).split(/\s+/).every((word) => all.includes(word)) ? 1 : 0;
});

const sql = {
  list: db.prepare("SELECT id, title, updated, project, assistant FROM chats WHERE owner = ? ORDER BY updated DESC"),
  get: db.prepare("SELECT id, title, updated, project, assistant FROM chats WHERE id = ? AND owner = ?"),
  create: db.prepare("INSERT INTO chats (id, owner, updated, project, assistant) VALUES (?, ?, ?, ?, ?)"),
  rename: db.prepare("UPDATE chats SET title = ? WHERE id = ?"),
  touch: db.prepare("UPDATE chats SET updated = ? WHERE id = ?"),
  remove: db.prepare("DELETE FROM chats WHERE id = ?"),
  // Searches titles, questions, answers and file names. The latest match per chat counts.
  search: db.prepare(`
    SELECT chats.id, title, text, max(position) FROM chats LEFT JOIN messages ON chat = chats.id
    WHERE owner = ? AND contains_all(?, title, text, (SELECT group_concat(value ->> 'name', ' ') FROM json_each(files)))
    GROUP BY chats.id ORDER BY updated DESC LIMIT 50`),
  messages: db.prepare("SELECT id, parent, role, text, state, files, answer FROM messages WHERE chat = ? ORDER BY position"),
  addOriginal: db.prepare("INSERT OR IGNORE INTO originals (chat, id, name, key) VALUES (?, ?, ?, ?)"),
  originals: db.prepare("SELECT name FROM originals WHERE chat = ?"),
  original: db.prepare("SELECT name, key FROM originals WHERE chat = ? AND id = ?"),
  add: db.prepare("INSERT OR IGNORE INTO messages (id, chat, parent, role, text, state, files, answer) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"),
};

/** The text of a file is stored with the message, its original under the same id in originals. */
type StoredFile = { id: string; name: string; info: string; text: string; images?: string[] };

function isFile(f: any): f is StoredFile {
  if (f?.images !== undefined && !(Array.isArray(f.images) && f.images.every((place: unknown) => typeof place === "string"))) return false;
  return typeof f?.id === "string" && typeof f.name === "string" && typeof f.info === "string" && typeof f.text === "string";
}

export const chats = new Hono<{ Variables: { id: string } }>();

chats.get("/", (c) => c.json(sql.list.all(owner(c))));

chats.post("/", async (c) => {
  const body: any = await c.req.json().catch(() => null);
  const project = body?.project ?? null;
  if (project !== null && !findProject(c, project)) return c.text("This project does not exist.", 404);
  const assistant = body?.assistant ?? null;
  if (assistant !== null && !(await findAssistant(assistant))) return c.text("This assistant does not exist.", 404);
  const id = randomUUID();
  sql.create.run(id, owner(c), Date.now(), project, assistant);
  return c.json({ id }, 201);
});

chats.post("/search", async (c) => {
  const body: any = await c.req.json().catch(() => null);
  const query = typeof body?.query === "string" ? body.query.trim().slice(0, 200) : "";
  if (!query) return c.text("The search term is missing.", 400);
  const found = sql.search.all(owner(c), query);
  return c.json(found.map(({ id, title, text }) => ({ id, title, excerpt: excerpt(String(text ?? ""), query) })));
});

/** The text around the first match. */
function excerpt(text: string, query: string) {
  const line = text.replace(/<(search|websearch|suche|websuche) .*?<\/\1>/gs, "").replace(/<\w+ (?:title|titel)="([^"\n]*)">/g, "$1 ").replace(/<\/(document|table|dokument|tabelle)>|[*#|`]/g, " ").replace(/\s+/g, " ").trim();
  const hits = plain(query).split(/\s+/).map((word) => plain(line).indexOf(word)).filter((at) => at >= 0);
  const start = Math.max(0, Math.min(...hits, line.length) - 30);
  return hits.length ? (start ? "…" : "") + line.slice(start, start + 120) : "";
}

// Applies to everything below: for this user, someone else's chat does not exist.
chats.use("/:id/*", async (c, next) => {
  const id = c.req.param("id");
  if (!sql.get.get(id, owner(c))) return c.text("This chat does not exist.", 404);
  c.set("id", id);
  await next();
});

chats.get("/:id", (c) => c.json(sql.get.get(c.var.id, owner(c))));

chats.patch("/:id", async (c) => {
  const body: any = await c.req.json().catch(() => null);
  const title = typeof body?.title === "string" ? body.title.trim().slice(0, 200) : "";
  if (!title) return c.text("The title is missing.", 400);
  sql.rename.run(title, c.var.id);
  return c.body(null, 204);
});

chats.delete("/:id", async (c) => {
  const originals = sql.originals.all(c.var.id) as Pick<Place, "name">[];
  sql.remove.run(c.var.id);
  await Promise.all(originals.map(removeOriginal));
  return c.body(null, 204);
});

chats.get("/:id/messages", (c) =>
  c.json(sql.messages.all(c.var.id).map((m) => ({ ...m, files: JSON.parse(m.files as string), answer: JSON.parse((m.answer as string | null) ?? "null") }))),
);

chats.post("/:id/messages", async (c) => {
  const m: any = await c.req.json().catch(() => null);
  const valid =
    typeof m?.id === "string" &&
    (m.parent === null || typeof m.parent === "string") &&
    ["user", "assistant"].includes(m.role) &&
    typeof m.text === "string" &&
    ["complete", "stopped", "error"].includes(m.state) &&
    Array.isArray(m.files) &&
    m.files.every(isFile) &&
    (m.answer == null || isAnswer(m.answer));
  if (!valid) return c.text("Invalid message.", 400);
  // The chat may have been deleted while the message was on its way.
  if (!sql.get.get(c.var.id, owner(c))) return c.text("This chat does not exist.", 404);
  const files = m.files.map(({ id, name, info, text, images }: StoredFile) => ({ id, name, info, text, images }));
  sql.add.run(m.id, c.var.id, m.parent, m.role, m.text, m.state, JSON.stringify(files), m.answer ? JSON.stringify(m.answer) : null);
  sql.touch.run(Date.now(), c.var.id);
  return c.body(null, 204);
});

chats.put("/:id/files/:file", async (c) => {
  const bytes = new Uint8Array(await c.req.arrayBuffer());
  if (!bytes.length) return c.text("The file is empty.", 400);
  const place = await saveOriginal(bytes);
  // The chat may have been deleted while the file was on its way.
  const isGone = !sql.get.get(c.var.id, owner(c));
  const isNew = !isGone && sql.addOriginal.run(c.var.id, c.req.param("file"), place.name, place.key).changes;
  if (!isNew) await removeOriginal(place);
  if (isGone) return c.text("This chat does not exist.", 404);
  return c.body(null, 204);
});

chats.get("/:id/files/:file", async (c) => {
  const found = sql.original.get(c.var.id, c.req.param("file")) as Place | undefined;
  if (!found) return c.text("This file does not exist.", 404);
  // For download only: that way a file can never run as a page of our server.
  c.header("Content-Type", "application/octet-stream");
  c.header("Content-Disposition", "attachment");
  return c.body(await openOriginal(found));
});
