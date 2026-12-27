import { Hono, type Context } from "hono";
import { randomUUID } from "node:crypto";
import { db, owner } from "./db.ts";
import { readUpload } from "./files.ts";
import { openOriginal, type Place, removeOriginal, saveOriginal } from "./originals.ts";

const sql = {
  list: db.prepare("SELECT id, name FROM projects WHERE owner = ? ORDER BY name COLLATE NOCASE"),
  get: db.prepare("SELECT id, name, instructions FROM projects WHERE id = ? AND owner = ?"),
  create: db.prepare("INSERT INTO projects (id, owner, name) VALUES (?, ?, ?)"),
  change: db.prepare("UPDATE projects SET name = coalesce(?, name), instructions = coalesce(?, instructions) WHERE id = ?"),
  remove: db.prepare("DELETE FROM projects WHERE id = ?"),
  files: db.prepare("SELECT id, name, info, text, images FROM project_files WHERE project = ? ORDER BY position"),
  addFile: db.prepare("INSERT INTO project_files (id, project, name, info, text, images, place, key) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"),
  original: db.prepare("SELECT place AS name, key FROM project_files WHERE project = ? AND id = ?"),
  removeFile: db.prepare("DELETE FROM project_files WHERE project = ? AND id = ?"),
  // All originals that disappear with the project: its own and those from its chats.
  originals: db.prepare(`
    SELECT place AS name FROM project_files WHERE project = ?1
    UNION ALL SELECT originals.name FROM originals JOIN chats ON chats.id = chat WHERE project = ?1`),
};

type Project = { id: string; name: string; instructions: string };

/** The project, if it belongs to the user. */
export function findProject(c: Context, id: unknown) {
  return typeof id === "string" ? (sql.get.get(id, owner(c)) as Project | undefined) : undefined;
}

const MAX_INSTRUCTIONS = 8000;
const toName = (name: unknown) => (typeof name === "string" ? name.trim().slice(0, 100) : "");

export const projects = new Hono<{ Variables: { project: Project } }>();

projects.get("/", (c) => c.json(sql.list.all(owner(c))));

projects.post("/", async (c) => {
  const body: any = await c.req.json().catch(() => null);
  const name = toName(body?.name);
  if (!name) return c.text("The name is missing.", 400);
  const id = randomUUID();
  sql.create.run(id, owner(c), name);
  return c.json({ id, name }, 201);
});

// Applies to everything below: for this user, someone else's project does not exist.
projects.use("/:id/*", async (c, next) => {
  const project = findProject(c, c.req.param("id"));
  if (!project) return c.text("This project does not exist.", 404);
  c.set("project", project);
  await next();
});

projects.get("/:id", (c) => {
  const files = sql.files.all(c.var.project.id).map((f) => ({ ...f, images: JSON.parse(f.images as string) }));
  return c.json({ ...c.var.project, files });
});

projects.patch("/:id", async (c) => {
  const body: any = await c.req.json().catch(() => null);
  const name = toName(body?.name) || null;
  const instructions = typeof body?.instructions === "string" ? body.instructions : null;
  if (name === null && instructions === null) return c.text("There is nothing to change.", 400);
  if (instructions?.length > MAX_INSTRUCTIONS) return c.text(`The limit is ${MAX_INSTRUCTIONS} characters.`, 400);
  sql.change.run(name, instructions, c.var.project.id);
  return c.body(null, 204);
});

projects.delete("/:id", async (c) => {
  const originals = sql.originals.all(c.var.project.id) as Pick<Place, "name">[];
  sql.remove.run(c.var.project.id);
  await Promise.all(originals.map(removeOriginal));
  return c.body(null, 204);
});

projects.post("/:id/files", async (c) => {
  const upload = await readUpload(c);
  if (upload instanceof Response) return upload;
  const { file, document } = upload;
  const place = await saveOriginal(new Uint8Array(await file.arrayBuffer()));
  // The project may have been deleted while the file was being read.
  if (!findProject(c, c.var.project.id)) {
    await removeOriginal(place);
    return c.text("This project does not exist.", 404);
  }
  const { text, info, images = [] } = document;
  const id = randomUUID();
  sql.addFile.run(id, c.var.project.id, file.name, info, text, JSON.stringify(images), place.name, place.key);
  return c.json({ id, name: file.name, info, text, images }, 201);
});

projects.get("/:id/files/:file", async (c) => {
  const found = sql.original.get(c.var.project.id, c.req.param("file")) as Place | undefined;
  if (!found) return c.text("This file does not exist.", 404);
  // For download only: that way a file can never run as a page of our server.
  c.header("Content-Type", "application/octet-stream");
  c.header("Content-Disposition", "attachment");
  return c.body(await openOriginal(found));
});

projects.delete("/:id/files/:file", async (c) => {
  const found = sql.original.get(c.var.project.id, c.req.param("file")) as Place | undefined;
  sql.removeFile.run(c.var.project.id, c.req.param("file"));
  if (found) await removeOriginal(found);
  return c.body(null, 204);
});
