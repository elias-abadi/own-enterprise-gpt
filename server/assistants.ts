import { Hono } from "hono";
import { readdir, readFile } from "node:fs/promises";

// Every text file in this folder is an assistant: a heading, one sentence of description, then the instructions.
// With the line "Company knowledge: no" it does not search the company's documents.
// Read again on every request, so a change applies at once and without a restart.
const folder = process.env.ASSISTANTS_DIR;

export type Assistant = { id: string; name: string; description: string; instructions: string; knowledge: boolean };

async function listAssistants(): Promise<Assistant[]> {
  if (!folder) return [];
  const files = await readdir(folder).catch((error) => {
    console.error("Cannot read the assistants folder:", error.message);
    return [];
  });
  const all = await Promise.all(files.filter((file) => /^[^.~].*\.md$/i.test(file)).map(read));
  return all.filter((a) => a !== undefined).sort((a, b) => a.name.localeCompare(b.name, "en"));
}

async function read(file: string): Promise<Assistant | undefined> {
  const text = await readFile(`${folder}/${file}`, "utf8").catch(() => "");
  let blocks = text.replace(/^\uFEFF/, "").replaceAll("\r", "").trim().split(/\n\s*\n/);
  const id = file.replace(/\.md$/i, "");
  const name = blocks[0]!.startsWith("# ") ? blocks.shift()!.slice(2).trim() : id;
  const description = blocks.shift()?.replace(/\s+/g, " ") ?? "";
  const all = blocks.length;
  blocks = blocks.filter((block) => !/^Company knowledge: *no\.?$/i.test(block.trim()));
  const knowledge = blocks.length === all;
  // Without instructions it would just be an ordinary chat.
  if (blocks.length === 0) return;
  return { id, name, description, instructions: blocks.join("\n\n"), knowledge };
}

/** Looks in the list, not for the file name. That way nobody can fetch other files. */
export async function findAssistant(id: unknown) {
  return (await listAssistants()).find((assistant) => assistant.id === id);
}

export const assistants = new Hono();

assistants.get("/", async (c) => c.json((await listAssistants()).map(({ id, name, description }) => ({ id, name, description }))));
