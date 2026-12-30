import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { download } from "../server/download.ts";

test("publish only a complete verified model, never a partial file", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "model-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "test.gguf");
  const asset = { url: "data:text/plain,abc", size: 3, hash: createHash("sha256").update("abc").digest("hex") };
  const signal = new AbortController().signal;
  const noop = () => {};
  await assert.rejects(download({ ...asset, hash: "wrong" }, path, signal, noop), /verification/);
  await assert.rejects(download({ ...asset, size: 2 }, path, signal, noop), /size/);
  await assert.rejects(download({ ...asset, size: 4 }, path, signal, noop), /verification/);
  const cancel = new AbortController();
  await assert.rejects(download(asset, path, cancel.signal, () => cancel.abort()));
  assert.deepEqual(await readdir(dir), []);
  let bytes = 0;
  await download(asset, path, signal, (n) => { bytes = n; });
  assert.equal(bytes, 3);
  assert.equal(await readFile(path, "utf8"), "abc");
});
