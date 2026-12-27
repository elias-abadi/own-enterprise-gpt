import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";

// Large files are stored next to the database. Inside it, saving and deleting would block the server for seconds.
const folder = `${process.env.DATA_DIR || "./data"}/files`;
mkdirSync(folder, { recursive: true });

/** Where a file is stored and what opens it. Only the database knows this. */
export type Place = { name: string; key: Uint8Array };

// Every key is used for exactly one file. That is why this starting value may always be the same.
const START = Buffer.alloc(12);
const TAG_LENGTH = 16;

/**
 * Stores a file encrypted with a key of its own.
 * Once the key is deleted from the database, whatever is left on the disk can no longer be read.
 */
export async function saveOriginal(bytes: Uint8Array): Promise<Place> {
  const place = { name: randomUUID(), key: randomBytes(32) };
  const cipher = createCipheriv("aes-256-gcm", place.key, START);
  const content = [cipher.update(bytes), cipher.final()];
  await writeFile(`${folder}/${place.name}`, Buffer.concat([...content, cipher.getAuthTag()]));
  return place;
}

/** Fails if the file is missing or was changed. */
export async function openOriginal({ name, key }: Place) {
  const stored = await readFile(`${folder}/${name}`);
  const decipher = createDecipheriv("aes-256-gcm", key, START, { authTagLength: TAG_LENGTH });
  decipher.setAuthTag(stored.subarray(-TAG_LENGTH));
  return Buffer.concat([decipher.update(stored.subarray(0, -TAG_LENGTH)), decipher.final()]);
}

export async function removeOriginal({ name }: Pick<Place, "name">) {
  // Without the key the file is unreadable anyway, so an error here only costs space.
  await rm(`${folder}/${name}`, { force: true }).catch((error) => console.error("File not removed:", error.code));
}
