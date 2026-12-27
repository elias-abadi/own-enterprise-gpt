import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, test } from "node:test";
import { sent, start } from "./start.ts";

let app: Awaited<ReturnType<typeof start>>;
before(async () => void (app = await start()));
after(() => app.stop());

const example = (name: string) => readFile(`tests/files/${name}`);
const newChat = async (home = {}) => ((await (await app.call("POST", "/api/chats", home)).json()) as { id: string }).id;
const ask = (content: string, more = {}) => app.call("POST", "/api/chat", { messages: [{ role: "user", content }], question: content, ...more });

test("reads the usual files", async () => {
  const expected: [name: string, info: string, text: RegExp][] = [
    ["quote.pdf", "2 pages", /2026-0417/],
    ["policy.docx", "Word", /Mobiles Arbeiten/],
    ["revenue.xlsx", "4 sheets", /\[Sheet Umsatz 2026\]/],
    ["strategy.pptx", "3 slides", /\[Slide 1\]/],
    ["macro.xlsm", "4 sheets", /Quartal/],
    ["scan.pdf", "1 page, scanned", /available as an image/],
    ["diagram.png", "Image", /^$/],
  ];
  await Promise.all(
    expected.map(async ([name, info, text]) => {
      const response = await app.upload(name, await example(name));
      assert.equal(response.status, 200, name);
      const document: any = await response.json();
      assert.equal(document.info, info, name);
      assert.match(document.text, text, name);
    }),
  );
});

test("reads files even if the server runs with node --watch", async () => {
  // node --watch sets this. Node then sends messages of its own through the same channel as our result.
  const watched = await start({ WATCH_REPORT_DEPENDENCIES: "1" });
  try {
    for (const name of ["quote.pdf", "policy.docx"]) assert.equal((await watched.upload(name, await example(name))).status, 200, name);
  } finally {
    await watched.stop();
  }
});

test("the content counts, not the extension", async () => {
  const response = await app.upload("misnamed.pdf", await example("policy.docx"));
  assert.equal(((await response.json()) as any).info, "Word");
});

test("reads umlauts in every common encoding", async () => {
  const text = "Größe, Straße";
  const files = {
    "UTF-8": Buffer.from(text),
    "Windows-1252": Buffer.from(text, "latin1"),
    "UTF-16": Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]),
  };
  for (const [name, bytes] of Object.entries(files)) {
    const response = await app.upload("note.txt", bytes);
    assert.equal(((await response.json()) as any).text, text, name);
  }
});

test("explains why a file does not work", async () => {
  const old = Buffer.concat([Buffer.from("d0cf11e0a1b11ae1", "hex"), Buffer.alloc(600)]);
  const cases: [name: string, bytes: Uint8Array, message: RegExp][] = [
    ["empty.txt", new Uint8Array(), /empty/],
    ["old.doc", old, /Old format/],
    ["secret.docx", Buffer.concat([old, Buffer.from("EncryptedPackage", "utf16le")]), /password/],
    ["photo.jpg", Buffer.from("\0\0\0\x18ftypheic\0\0\0\0", "latin1"), /HEIC/],
    ["broken.png", Buffer.from("no image"), /damaged/],
    ["broken.pdf", Buffer.from("%PDF-1.7 cut off"), /Not readable|No readable text/],
    ["program.exe", Buffer.from("MZ\0\0\0"), /Supported are/],
  ];
  for (const [name, bytes, message] of cases) {
    const response = await app.upload(name, bytes);
    assert.ok(response.status >= 400, name);
    assert.match(await response.text(), message, name);
  }
});

test("saves, finds, renames and deletes chats", async () => {
  const id = await newChat();
  const message = { id: "m1", parent: null, role: "user", text: "Where is the giraffe?", state: "complete", files: [] };
  assert.equal((await app.call("POST", `/api/chats/${id}/messages`, message)).status, 204);
  assert.equal((await app.call("PATCH", `/api/chats/${id}`, { title: "Zoo" })).status, 204);

  const found: any = await (await app.call("POST", "/api/chats/search", { query: "giraffe" })).json();
  assert.deepEqual(found.map((chat: any) => [chat.id, chat.title]), [[id, "Zoo"]]);

  assert.equal((await app.call("DELETE", `/api/chats/${id}`)).status, 204);
  assert.equal((await app.call("GET", `/api/chats/${id}/messages`)).status, 404);
  assert.deepEqual(await (await app.call("POST", "/api/chats/search", { query: "giraffe" })).json(), []);
});

test("originals are encrypted and disappear with the chat", async () => {
  const id = await newChat();
  const secret = Buffer.from("strictly confidential content");
  assert.equal((await app.call("PUT", `/api/chats/${id}/files/f1`, secret)).status, 204);
  const stored = async () => (await readdir(`${app.data}/files`, { recursive: true, withFileTypes: true })).filter((e) => e.isFile());

  const [file] = await stored();
  assert.ok(!(await readFile(`${file!.parentPath}/${file!.name}`)).includes("confidential"));
  assert.deepEqual(Buffer.from(await (await app.call("GET", `/api/chats/${id}/files/f1`)).arrayBuffer()), secret);

  await app.call("DELETE", `/api/chats/${id}`);
  assert.equal((await stored()).length, 0);
});

test("projects pass their instructions to the model and delete their chats with them", async () => {
  const { id }: any = await (await app.call("POST", "/api/projects", { name: "Trade fair" })).json();
  await app.call("PATCH", `/api/projects/${id}`, { instructions: "Always answer like a pirate." });
  assert.equal((await app.upload("quote.pdf", await example("quote.pdf"), `/api/projects/${id}/files`)).status, 201);
  const chat = await newChat({ project: id });

  await (await ask("Hello", { project: id })).text();
  assert.match(JSON.stringify(sent.model.at(-1).messages[0]), /pirate/);

  assert.equal((await app.call("DELETE", `/api/projects/${id}`)).status, 204);
  assert.equal((await app.call("GET", `/api/chats/${chat}/messages`)).status, 404);
});

/** Asks until the source is there, because the folder is read in the background after the start. */
async function askKnowledge(server = app) {
  const question = "How many vacation days do I have?";
  let answer = "";
  for (let i = 0; i < 40 && !answer.includes("Working Hours and Vacation.md"); i++) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    answer = await (await server.call("POST", "/api/chat", { messages: [{ role: "user", content: question }], question })).text();
  }
  return answer;
}

test("the model finds company knowledge and the answer contains the source", async () => {
  const answer = await askKnowledge();
  assert.match(answer, /<search words="vacation days">.*Working Hours and Vacation\.md/);
  assert.match(answer, /This is the answer\./);
});

test("a company file that was unreadable once works after the next start", async () => {
  const folder = await mkdtemp(join(tmpdir(), "own-gpt-test-"));
  const first = await start({ DATA_DIR: folder });
  await askKnowledge(first).finally(first.stop);
  const db = new DatabaseSync(`${folder}/knowledge.db`);
  db.exec("DELETE FROM passages; UPDATE files SET text = '', first = 1, last = 0");
  db.close();
  const second = await start({ DATA_DIR: folder });
  try {
    assert.match(await askKnowledge(second), /Working Hours and Vacation\.md/);
  } finally {
    await second.stop();
    await rm(folder, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("assistants get their instructions and only search if they may", async () => {
  const usesKnowledge = () => sent.model.at(-1).tools.some((tool: any) => tool.function.name === "search_company_knowledge");
  await (await ask("Hello", { assistant: "email" })).text();
  assert.match(sent.model.at(-1).messages[0].content, /finished email with a subject line/);
  assert.equal(usesKnowledge(), false);
  await (await ask("Hello", { assistant: "new-to-the-team" })).text();
  assert.equal(usesKnowledge(), true);
  assert.equal((await ask("Hello", { assistant: "../../.env" })).status, 404);
});

test("only typed questions reach the web search", async () => {
  sent.model.length = sent.web.length = 0;
  const answer = await (await ask("<file>SECRET</file> What applies there?", { web: ["What applies in Germany?", "And in France?"] })).text();

  const forQuery = sent.model.find((body) => !body.stream);
  assert.ok(!JSON.stringify(forQuery).includes("SECRET"));
  assert.deepEqual(sent.web, ["search words from the model"]);
  assert.match(answer, /example\.org/);
  assert.ok(!answer.includes("javascript:"), "only real web addresses");
});

test("without the switch nobody asks the web", async () => {
  sent.web.length = 0;
  await (await ask("What is the weather like?")).text();
  assert.deepEqual(sent.web, []);
});

test("rejects what is not allowed", async () => {
  assert.equal((await app.call("POST", "/api/chat", { messages: "nonsense" })).status, 400);
  assert.equal((await app.call("GET", "/api/chats/does-not-exist/messages")).status, 404);
  const remoteImage = [{ role: "user", content: [{ type: "image_url", image_url: { url: "https://other.example/x.jpg" } }] }];
  assert.equal((await app.call("POST", "/api/chat", { messages: remoteImage })).status, 400);
  // This is what a form on another website looks like.
  const form = new FormData();
  form.append("file", new File(["x"], "x.txt"));
  assert.equal((await app.call("POST", "/api/files", form, "https://other.example")).status, 403);
  const policy = (await app.call("GET", "/api/info")).headers.get("content-security-policy");
  assert.match(policy ?? "", /default-src 'self'/);
});

test("reports when the model refuses", async () => {
  assert.ok((await ask("TOO LONG")).status >= 400);
});

test("without setup there is neither web search nor company knowledge", async () => {
  const bare = await start({ WEB_SEARCH_URL: "", KNOWLEDGE_DIR: "", ASSISTANTS_DIR: "" });
  try {
    assert.equal(((await (await bare.call("GET", "/api/info")).json()) as any).web, false);
    assert.deepEqual(await (await bare.call("GET", "/api/assistants")).json(), []);
    const body = { messages: [{ role: "user", content: "Hello" }], web: ["Hello"] };
    assert.equal((await bare.call("POST", "/api/chat", body)).status, 403);
  } finally {
    await bare.stop();
  }
});
