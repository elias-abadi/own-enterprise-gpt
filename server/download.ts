import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, rename, rm, statfs } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

type Asset = { url: string; size: number; hash: string };
export const engine: Asset = {
  url: "https://github.com/ggml-org/llama.cpp/releases/download/b13805/llama-b13805-bin-win-cpu-x64.zip",
  size: 27822940, hash: "af28a189f4e95251f042aae6cca8a7574164f8bab1f3884db5403ef808d5a1fd",
};

// Only catalog assets reach this function. Publish the file after the entire stream matches.
export async function download(asset: Asset, path: string, signal: AbortSignal, progress: (bytes: number) => void) {
  await mkdir(dirname(path), { recursive: true });
  const disk = await statfs(dirname(path));
  if (disk.bavail * disk.bsize < asset.size + 100_000_000) throw Error("Free up some disk space and try again.");
  const part = path + "." + randomUUID() + ".part";
  const hash = createHash("sha256");
  let bytes = 0;
  try {
    const response = await fetch(asset.url, { signal });
    if (!response.ok || !response.body) throw Error("Download unavailable. Try again later.");
    await pipeline(response.body, async function* (chunks) {
      for await (const chunk of chunks) {
        bytes += chunk.length;
        if (bytes > asset.size) throw Error("Unexpected file size.");
        hash.update(chunk);
        progress(bytes);
        yield chunk;
      }
    }, createWriteStream(part, { flags: "wx" }), { signal });
    if (bytes !== asset.size || hash.digest("hex") !== asset.hash) throw Error("File verification failed. Please retry.");
    signal.throwIfAborted();
    await rename(part, path);
  } finally {
    await rm(part, { force: true });
  }
}

export async function installEngine(folder: string, signal: AbortSignal, progress: (bytes: number) => void) {
  const temp = await mkdtemp(join(dirname(folder), "setup-"));
  const zip = join(temp, "runtime.zip");
  try {
    await download(engine, zip, signal, progress);
    const out = join(temp, "runtime");
    await mkdir(out);
    await promisify(execFile)(join(process.env.SystemRoot!, "System32", "tar.exe"), ["-xf", zip, "-C", out], { windowsHide: true, signal });
    await rename(out, folder);
  } finally {
    await rm(temp, { recursive: true, force: true, maxRetries: 3 });
  }
}
