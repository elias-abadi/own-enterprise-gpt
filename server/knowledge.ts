import { Hono } from "hono";
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { searchModel, similarity, toMeaning } from "./meaning.ts";
import { readInWorker, READABLE, typeOf } from "./files.ts";

// The company chooses a folder. Everyone who uses the chat may read what is in it.
const folder = process.env.KNOWLEDGE_DIR;
export const hasKnowledge = Boolean(folder);

const MINUTES_BETWEEN_SCANS = 5;
/** Maybe it was not the file's fault. So an unreadable one gets a new chance after this time and after every start. */
const HOURS_BETWEEN_TRIES = 24;
const MAX_BYTES = 50 * 1024 * 1024;
/** Characters per passage. Small enough for precise results, large enough for a whole thought. */
const PASSAGE = 1500;
const HITS = 6;
/** At most this many by meaning. The rest are word matches, which are more precise for numbers and names. */
const HITS_BY_MEANING = 4;

// A file of its own that needs no backup: if it is missing, the server reads the folder again.
const data = process.env.DATA_DIR || "./data";
mkdirSync(data, { recursive: true });
const db = new DatabaseSync(hasKnowledge ? `${data}/knowledge.db` : ":memory:");
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA secure_delete = ON;

  -- The passages of a file are stored without gaps in passages, from first to last.
  CREATE TABLE IF NOT EXISTS files (
    path    TEXT PRIMARY KEY,
    id      TEXT NOT NULL UNIQUE,
    version TEXT NOT NULL,
    info    TEXT NOT NULL,
    text    TEXT NOT NULL,
    first   INTEGER NOT NULL,
    last    INTEGER NOT NULL
  ) STRICT;

  -- trigram also finds parts of words. Otherwise "vacation" would not find "vacations".
  CREATE VIRTUAL TABLE IF NOT EXISTS passages USING fts5 (name, text, place UNINDEXED, tokenize = "trigram remove_diacritics 1");

  -- The meaning of every passage, see meaning.ts. Only comparable if it comes from the same model.
  CREATE TABLE IF NOT EXISTS meanings (
    passage INTEGER PRIMARY KEY,
    model   TEXT NOT NULL,
    vector  BLOB NOT NULL
  ) STRICT;
`);

const sql = {
  versions: db.prepare("SELECT path, version, text <> '' AS isRead FROM files"),
  file: db.prepare("SELECT path, info, text FROM files WHERE id = ? AND text <> ''"),
  range: db.prepare("SELECT first, last FROM files WHERE path = ?"),
  end: db.prepare("SELECT coalesce(max(rowid), 0) AS end FROM passages"),
  addFile: db.prepare("INSERT INTO files (path, id, version, info, text, first, last) VALUES (?, ?, ?, ?, ?, ?, ?)"),
  addPassage: db.prepare("INSERT INTO passages (rowid, name, text, place) VALUES (?, ?, ?, ?)"),
  removeFile: db.prepare("DELETE FROM files WHERE path = ?"),
  removePassages: db.prepare("DELETE FROM passages WHERE rowid BETWEEN ? AND ?"),
  meanings: db.prepare("SELECT passage, vector FROM meanings WHERE model = ?"),
  addMeaning: db.prepare("INSERT OR REPLACE INTO meanings (passage, model, vector) VALUES (?, ?, ?)"),
  removeMeanings: db.prepare("DELETE FROM meanings WHERE passage BETWEEN ? AND ?"),
  passages: db.prepare("SELECT rowid AS passage, name, text FROM passages"),
  passage: db.prepare(`
    SELECT passages.rowid AS passage, files.id, passages.name, passages.text, passages.place
    FROM passages JOIN files ON passages.rowid BETWEEN first AND last WHERE passages.rowid = ?`),
  search: db.prepare(`
    SELECT passages.rowid AS passage, files.id, passages.name, passages.text, passages.place
    FROM passages JOIN files ON passages.rowid BETWEEN first AND last
    WHERE passages MATCH ? ORDER BY rank LIMIT ${HITS}`),
};

export type Passage = { passage: number; id: string; name: string; text: string; place: string };

/** The meaning of all passages. Kept in memory so that a search takes only milliseconds. */
const meanings = new Map<number, Float32Array>();
if (searchModel) {
  for (const { passage, vector } of sql.meanings.all(searchModel) as { passage: number; vector: Uint8Array }[]) {
    meanings.set(passage, new Float32Array(vector.slice().buffer));
  }
}

/** The best passages: first by meaning, then by words. */
export async function searchKnowledge(query: string, signal?: AbortSignal) {
  const similar = await searchMeaning(query, signal).catch((error) => {
    signal?.throwIfAborted();
    // Without the search model, word search still works.
    console.error("Search model not reachable:", error.message);
    return [];
  });
  const found = new Map([...similar, ...searchWords(query)].map((p) => [p.passage, p]));
  return [...found.values()].slice(0, HITS);
}

async function searchMeaning(query: string, signal?: AbortSignal) {
  if (!searchModel || meanings.size === 0) return [];
  const [wanted] = await toMeaning([query], signal);
  const best = [...meanings].map(([passage, vector]) => ({ passage, score: similarity(wanted!, vector) }));
  best.sort((a, b) => b.score - a.score);
  return best.slice(0, HITS_BY_MEANING).flatMap(({ passage }) => sql.passage.all(passage) as Passage[]);
}

/** The rarer a word is in company knowledge, the more it counts. */
function searchWords(query: string) {
  const words = query.toLowerCase().match(/[\p{L}\d]{3,}/gu) ?? [];
  // Long words also by their beginning: "reimbursement" should find "reimburse".
  const parts = new Set(words.flatMap((word) => (word.length > 7 ? [word, word.slice(0, 6)] : [word])));
  if (parts.size === 0) return [];
  return sql.search.all([...parts].slice(0, 60).map((part) => `"${part}"`).join(" OR ")) as Passage[];
}

/** When an unreadable file was last tried. */
const triedAt = new Map<string, number>();

/** Compares the folder with what has already been read. */
async function scan() {
  // If this fails, for example because a network drive is missing, everything already read is kept.
  const entries = await readdir(folder!, { recursive: true, withFileTypes: true });
  const gone = new Map((sql.versions.all() as { path: string; version: string; isRead: number }[]).map((f) => [f.path, f]));
  let read = 0;
  for (const entry of entries) {
    // Next to an open file, Office puts a lock file that starts with ~$.
    if (!entry.isFile() || /^[.~]/.test(entry.name) || !READABLE.includes(typeOf(entry.name))) continue;
    const full = join(entry.parentPath, entry.name);
    const path = relative(folder!, full);
    const found = await stat(full).catch(() => undefined);
    // Just deleted or moved. Next time it will be right again.
    if (!found) continue;
    const version = `${found.mtimeMs} ${found.size}`;
    const known = gone.get(path);
    gone.delete(path);
    const isWaiting = Date.now() - (triedAt.get(path) ?? 0) < HOURS_BETWEEN_TRIES * 3_600_000;
    if (known?.version === version && (known.isRead || isWaiting)) continue;
    const bytes = found.size > MAX_BYTES ? undefined : await readFile(full).catch(() => null);
    // Locked right now, for example open in Word. The old version stays, the next pass tries again.
    if (bytes === null) continue;
    const document = await readOne(path, bytes);
    replace(path, version, document);
    if (document.text) read++;
    else triedAt.set(path, Date.now());
  }
  for (const path of gone.keys()) replace(path);
  await addMeanings();
  if (read || gone.size) console.log(`Company knowledge: ${read} files read, ${gone.size} removed.`);
}

let answering = 0;
/** Both models often share one graphics card. While someone is waiting for an answer, reading pauses. */
export async function* first<T>(answer: AsyncGenerator<T>) {
  answering++;
  try {
    yield* answer;
  } finally {
    answering--;
  }
}

/** Adds the meaning where it is still missing. Until then, word search already finds these passages. */
async function addMeanings() {
  if (!searchModel) return;
  const missing = (sql.passages.all() as { passage: number; name: string; text: string }[]).filter((p) => !meanings.has(p.passage));
  // Small, so that a new question has to wait a moment at most.
  const AT_ONCE = 4;
  for (let i = 0; i < missing.length; i += AT_ONCE) {
    while (answering > 0) await new Promise((resolve) => setTimeout(resolve, 200));
    const some = missing.slice(i, i + AT_ONCE);
    const vectors = await toMeaning(some.map((p) => `${p.name}\n${p.text}`));
    db.exec("BEGIN");
    some.forEach(({ passage }, k) => sql.addMeaning.run(passage, searchModel!, new Uint8Array(vectors[k]!.buffer)));
    db.exec("COMMIT");
    some.forEach(({ passage }, k) => meanings.set(passage, vectors[k]!));
  }
}

/** An unreadable file is remembered without text, otherwise every pass would try it again. */
async function readOne(path: string, bytes: Buffer | undefined) {
  try {
    if (!bytes) throw new Error("too large");
    const document = await readInWorker(typeOf(path), new Uint8Array(bytes), false);
    if (!document.text.trim()) throw new Error("no readable text, possibly a scan");
    return document;
  } catch (error) {
    console.error(`Company knowledge: ${path} is missing, ${(error as Error).message}.`);
    return { text: "", info: "" };
  }
}

/** Replaces a file and its passages, or removes it if there is no new version. */
function replace(path: string, version?: string, document?: { text: string; info: string }) {
  db.exec("BEGIN");
  try {
    const old = sql.range.get(path) as { first: number; last: number } | undefined;
    if (old) {
      sql.removePassages.run(old.first, old.last);
      sql.removeMeanings.run(old.first, old.last);
      for (let i = old.first; i <= old.last; i++) meanings.delete(i);
    }
    sql.removeFile.run(path);
    if (version && document) {
      const first = (sql.end.get() as { end: number }).end + 1;
      const passages = toPassages(document.text);
      passages.forEach((p, i) => sql.addPassage.run(first + i, basename(path), p.text, p.place));
      // Calculated from the path, so that sources in old chats stay correct after reading again.
      const id = createHash("sha256").update(path).digest("hex").slice(0, 32);
      sql.addFile.run(path, id, version, document.info, document.text, first, first + passages.length - 1);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/** Splits a text at pages, slides and sheets and then at paragraphs. readDocument.ts defines which line names a place. */
export function toPassages(text: string) {
  const [start = "", ...rest] = text.split(/^\[((?:Page|Slide) \d+|Sheet .+)\]$/m);
  const sections = [{ place: "", text: start }];
  for (let i = 0; i < rest.length; i += 2) sections.push({ place: rest[i]!, text: rest[i + 1]! });

  return sections.flatMap(({ place, text }) => {
    const passages: string[] = [];
    let passage = "";
    for (const block of text.split(/\n\s*\n/).flatMap(splitLong)) {
      // A heading belongs to what follows.
      const isFull = passage.length + block.length > PASSAGE || (block.startsWith("#") && passage.length > PASSAGE / 5);
      if (passage && isFull) {
        passages.push(passage);
        passage = "";
      }
      passage += (passage && "\n\n") + block;
    }
    passages.push(passage);
    return passages.map((text) => ({ place, text: text.trim() })).filter((p) => p.text);
  });
}

/** Splits a paragraph that is too long at its lines. In a table, the header is repeated above every part, otherwise the numbers would mean nothing. */
function splitLong(block: string) {
  if (block.length <= PASSAGE) return [block];
  const lines = block.trim().split("\n").flatMap((line) => line.match(new RegExp(`.{1,${PASSAGE}}`, "gsu")) ?? []);
  const head = /^\|[\s:|-]+\|$/.test(lines[1] ?? "") ? lines.splice(0, 2).join("\n") + "\n" : "";
  const parts = [head];
  for (const line of lines) {
    if (parts.at(-1)!.length + line.length > PASSAGE && parts.at(-1) !== head) parts.push(head);
    parts[parts.length - 1] += line + "\n";
  }
  return parts;
}

if (hasKnowledge) {
  const keepScanning = async () => {
    await scan().catch((error) => console.error("Company knowledge not updated:", error.message));
    setTimeout(keepScanning, MINUTES_BETWEEN_SCANS * 60_000);
  };
  keepScanning();
}

export const knowledge = new Hono();

knowledge.get("/:id", (c) => {
  const file = sql.file.get(c.req.param("id")) as { path: string; info: string; text: string } | undefined;
  if (!file) return c.text("This file is no longer in company knowledge.", 404);
  return c.json({ id: c.req.param("id"), name: basename(file.path), info: file.info, text: file.text, images: [] });
});

knowledge.get("/:id/original", async (c) => {
  // The path comes from our database, never from the request.
  const file = sql.file.get(c.req.param("id")) as { path: string } | undefined;
  const bytes = file && (await readFile(join(folder!, file.path)).catch(() => undefined));
  if (!bytes) return c.text("This file is no longer in company knowledge.", 404);
  c.header("Content-Type", "application/octet-stream");
  c.header("Content-Disposition", "attachment");
  return c.body(bytes);
});
