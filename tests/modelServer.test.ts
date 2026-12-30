import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runGGUF, withGraphics } from "../server/gguf.ts";
import { isPrivateHost, serverLabel, startLMStudio } from "../server/modelServer.ts";

test("only auto-start LM Studio on its default endpoint or by explicit local opt-in", () => {
  const standard = new URL("http://127.0.0.1:1234/v1");
  const other = new URL("http://localhost:11434/v1");
  assert.equal(startLMStudio(standard), true);
  assert.equal(startLMStudio(standard, "false"), false);
  assert.equal(startLMStudio(other), false);
  assert.equal(startLMStudio(other, "true"), true);
  assert.equal(startLMStudio(new URL("http://model.example:1234/v1"), "true"), false);
});

test("never expose credentials, paths or query parameters in the model label", () => {
  assert.equal(serverLabel(new URL("https://user:pass@model.example:8443/private?token=secret")), "model.example:8443");
  assert.equal(serverLabel(new URL("http://[::1]:8080/v1")), "Local server");
});

test("reject missing files and invalid context before starting a worker", async () => {
  await assert.rejects(runGGUF("tests/files/quote.pdf"), /existing GGUF/);
  await assert.rejects(runGGUF("missing.gguf"), /existing GGUF/);
  await assert.rejects(runGGUF("missing.gguf", undefined, -1), /not be negative/);
});

test("use graphics support next to the engine and respect an own setting", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "engine-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const engine = join(dir, "llama-server.exe");
  assert.deepEqual(withGraphics(engine, {}), {});
  await mkdir(join(dir, "vulkan"));
  await writeFile(join(dir, "vulkan", "ggml-vulkan.dll"), "");
  assert.equal(withGraphics(engine, {}).GGML_BACKEND_PATH, join(dir, "vulkan", "ggml-vulkan.dll"));
  assert.equal(withGraphics(engine, { GGML_BACKEND_PATH: "own.dll" }).GGML_BACKEND_PATH, "own.dll");
});

test("tell the own network from the internet", () => {
  for (const host of ["localhost", "127.0.0.1", "[::1]", "10.0.0.5", "172.20.1.1", "192.168.178.20", "100.100.1.1", "gpu-server", "ai.fritz.box", "llm.office.local"]) assert.equal(isPrivateHost(host), true, host);
  for (const host of ["api.example.com", "8.8.8.8", "172.32.0.1", "100.128.0.1", "10.evil.com", "localhost.evil.com", "[2001:db8::1]", "169.254.169.254"]) assert.equal(isPrivateHost(host), false, host);
});
