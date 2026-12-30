import type { Context } from "hono";
import { mkdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

// All chats and projects live in this file, the uploaded originals next to it in the files folder. Back up both.
const folder = process.env.DATA_DIR || "./data";
mkdirSync(folder, { recursive: true });
export const db = new DatabaseSync(`${folder}/chats.db`);

db.exec(`
  -- Deleted text is overwritten in the file, not just hidden.
  PRAGMA secure_delete = ON;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS projects (
    id           TEXT PRIMARY KEY,
    owner        TEXT NOT NULL,
    name         TEXT NOT NULL,
    instructions TEXT NOT NULL DEFAULT ''
  ) STRICT;
  CREATE INDEX IF NOT EXISTS projects_by_owner ON projects (owner);

  -- Unlike with a message, text, location and key are stored together here.
  CREATE TABLE IF NOT EXISTS project_files (
    position INTEGER PRIMARY KEY,
    id       TEXT NOT NULL UNIQUE,
    project  TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    name     TEXT NOT NULL,
    info     TEXT NOT NULL,
    text     TEXT NOT NULL,
    images   TEXT NOT NULL,
    place    TEXT NOT NULL,
    key      BLOB NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS files_by_project ON project_files (project);

  CREATE TABLE IF NOT EXISTS chats (
    id      TEXT PRIMARY KEY,
    owner   TEXT NOT NULL,
    title   TEXT NOT NULL DEFAULT '',
    updated INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS chats_by_owner ON chats (owner, updated);

  CREATE TABLE IF NOT EXISTS messages (
    position INTEGER PRIMARY KEY,
    id       TEXT NOT NULL,
    chat     TEXT NOT NULL REFERENCES chats (id) ON DELETE CASCADE,
    parent   TEXT,
    role     TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    text     TEXT NOT NULL,
    state    TEXT NOT NULL CHECK (state IN ('complete', 'stopped', 'error')),
    files    TEXT NOT NULL DEFAULT '[]',
    UNIQUE (chat, id)
  ) STRICT;

  -- Where the original of an uploaded file is stored, and its key.
  CREATE TABLE IF NOT EXISTS originals (
    chat  TEXT NOT NULL REFERENCES chats (id) ON DELETE CASCADE,
    id    TEXT NOT NULL,
    name  TEXT NOT NULL,
    key   BLOB NOT NULL,
    PRIMARY KEY (chat, id)
  ) STRICT;

  -- Model servers and cloud providers added in the app. The keys never leave the server, see connections.ts.
  CREATE TABLE IF NOT EXISTS connections (
    id   TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    url  TEXT NOT NULL,
    key  TEXT NOT NULL
  ) STRICT;
`);

/** Adds a column that older databases do not have yet. */
function addColumn(table: string, name: string, definition: string) {
  const exists = db.prepare("SELECT 1 FROM pragma_table_info(?) WHERE name = ?").get(table, name);
  if (!exists) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
}
addColumn("messages", "files", "TEXT NOT NULL DEFAULT '[]'");
// The parts of an answer, see answer.ts. Older answers only have their text, web/oldAnswers.ts reads those.
addColumn("messages", "answer", "TEXT");
addColumn("chats", "project", "TEXT REFERENCES projects (id) ON DELETE CASCADE");
// The name of the file, see assistants.ts.
addColumn("chats", "assistant", "TEXT");
db.exec("CREATE INDEX IF NOT EXISTS chats_by_project ON chats (project)");

// There is no login yet. Once there is, this is the place that returns the signed-in user.
export const owner = (_c: Context) => "lokal";
