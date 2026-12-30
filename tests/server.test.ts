import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, test } from "node:test";
import { sent, start, startProvider } from "./start.ts";

let app: Awaited<ReturnType<typeof start>>;
before(async () => void (app = await start()));
after(() => app.stop());

const example = (name: string) => readFile(`tests/files/${name}`);
const newChat = async (home = {}) => ((await (await app.call("POST", "/api/chats", home)).json()) as { id: string }).id;
/** The events of an answer. */
const read = async (response: Response) => {
  const text = await response.text();
  return response.ok ? text.trim().split("\n").map((line) => JSON.parse(line)) : [{ type: "refused", message: text }];
};
const textIn = (events: any[]) => events.map((event) => (event.type === "text" ? event.text : "")).join("");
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

test("stores the parts of an answer and searches only what was answered", async () => {
  const id = await newChat();
  const answer = { parts: [{ type: "thinking", text: "Perhaps a zebra?" }, { type: "text", text: "It is an okapi." }], model: "test" };
  const message = { id: "a1", parent: null, role: "assistant", text: "It is an okapi.", answer, state: "complete", files: [] };
  assert.equal((await app.call("POST", `/api/chats/${id}/messages`, message)).status, 204);
  const [stored]: any = await (await app.call("GET", `/api/chats/${id}/messages`)).json();
  assert.deepEqual(stored.answer, answer);
  const find = async (query: string) => ((await (await app.call("POST", "/api/chats/search", { query })).json()) as any[]).length;
  assert.deepEqual([await find("okapi"), await find("zebra")], [1, 0]);
  // Files are found by their title, also in old German answers, and the excerpt shows no tags.
  for (const [word, text] of [["giraffa", '<document title="Giraffa">\nTall\n</document>'], ["nashorn", '<suche begriffe="x">[]</suche><dokument titel="Nashorn">\nGrau\n</dokument>']]) {
    await app.call("POST", `/api/chats/${id}/messages`, { ...message, id: word, text, answer: null });
    const [hit]: any = await (await app.call("POST", "/api/chats/search", { query: word })).json();
    assert.match(hit.excerpt, new RegExp(`^${word} `, "i"));
    assert.doesNotMatch(hit.excerpt, /[<>=]/);
  }
  assert.equal((await app.call("POST", `/api/chats/${id}/messages`, { ...message, id: "a2", answer: { parts: "nonsense" } })).status, 400);
  for (const part of [{ type: "tool", id: "1", name: "search_web", state: "done", words: "" }, { type: "file" }, { type: "unknown" }]) {
    assert.equal((await app.call("POST", `/api/chats/${id}/messages`, { ...message, id: "a3", answer: { parts: [part] } })).status, 400);
  }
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
  let answer: any[] = [];
  for (let i = 0; i < 40 && !JSON.stringify(answer).includes("Working Hours and Vacation.md"); i++) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    answer = await read(await server.call("POST", "/api/chat", { messages: [{ role: "user", content: question }], question }));
  }
  return answer;
}

test("the model finds company knowledge and the answer contains the source", async () => {
  const answer = await askKnowledge();
  const steps = answer.filter((event) => event.type === "tool");
  assert.deepEqual(steps.map((step) => [step.state, step.words]), [["running", "vacation days"], ["done", "vacation days"]]);
  assert.ok(steps[1].files.some((file: any) => file.name === "Working Hours and Vacation.md"));
  assert.equal(textIn(answer), "This is the answer.");
  assert.equal(answer.at(0).type, "model");
  assert.equal(answer.at(-1).type, "done");
  assert.match(JSON.stringify(sent.model.at(-1).messages), /"signature":"signed"/);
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
    assert.match(JSON.stringify(await askKnowledge(second)), /Working Hours and Vacation\.md/);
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

test("list model IDs once and isolate selections between requests", async () => {
  const { connections } = await (await app.call("GET", "/api/models")).json();
  assert.deepEqual(connections.map((c: any) => [c.id, c.label, c.removable, c.images]), [["default", "Local server", false, true]]);
  assert.deepEqual((await (await app.call("GET", "/api/models/default")).json()).models.map((m: any) => m.ref), ["second-model", "test"]);
  for (const model of [" ", 42, "a\nb", {}]) assert.equal((await ask("Hi", { model })).status, 400);
  const question = "What is new? ".repeat(12);
  await (await ask(question, { model: "alternate", web: [question] })).text();
  assert.deepEqual(sent.model.slice(-2).map((m) => m.model), ["alternate", "alternate"]);
  await (await ask("Another tab")).text();
  assert.equal(sent.model.at(-1).model, "test");
});

test("plain chat works without a configured model name or function calls", async () => {
  const plain = await start({ MODEL_NAME: "", MODEL_CONTEXT: "4096", MODEL_TOOLS: "false" });
  try {
    assert.equal((await (await plain.call("GET", "/api/models")).json()).connections[0].budget, 2048);
    const body = { messages: [{ role: "user", content: "Hello" }] };
    assert.equal((await plain.call("POST", "/api/chat", body)).status, 400);
    const response = await plain.call("POST", "/api/chat", { ...body, model: "manual" });
    assert.equal(textIn(await read(response)), "This is the answer.");
    assert.equal(sent.model.at(-1).tools, undefined);
    assert.doesNotMatch(sent.model.at(-1).messages[0].content, /matching tool|search_company_knowledge|In attached files/);
  } finally {
    await plain.stop();
  }
});

test("a locked model cannot be switched, not even past the interface", async () => {
  const locked = await start({ MODEL_LOCKED: "true" });
  try {
    const body = { messages: [{ role: "user", content: "Hello" }] };
    assert.equal(textIn(await read(await locked.call("POST", "/api/chat", body))), "This is the answer.");
    const before = sent.model.length;
    for (const model of ["second-model", "download:Qwen3-0.6B"]) assert.equal((await locked.call("POST", "/api/chat", { ...body, model })).status, 403);
    assert.equal(sent.model.length, before);
    assert.equal((await locked.call("POST", "/api/connections", { url: "https://api.example.com/v1" })).status, 403);
    assert.equal((await locked.call("POST", "/api/local/use", { id: "Qwen3-0.6B" })).status, 403);
  } finally {
    await locked.stop();
  }
});

test("one-file mode never pretends a second model is available", async () => {
  const single = await start({ LOCAL_GGUF_ACTIVE: "true" });
  try {
    assert.equal((await (await single.call("GET", "/api/info")).json()).singleFile, true);
    const body = { messages: [{ role: "user", content: "Hi" }], model: "different" };
    assert.equal((await single.call("POST", "/api/chat", body)).status, 400);
  } finally {
    await single.stop();
  }
});

test("catalog actions only accept known model IDs and do not fall back to another server", async () => {
  const data = await (await app.call("GET", "/api/local")).json();
  assert.equal(data.models.length, 3);
  assert.ok(data.models.every((m: { installed: boolean }) => !m.installed));
  for (const id of ["../chats.db", "https://example.org/", "unknown"]) {
    assert.equal((await app.call("POST", "/api/local/use", { id })).status, 400);
    assert.equal((await app.call("POST", "/api/local/remove", { id })).status, 400);
  }
  const before = sent.model.length;
  assert.equal((await ask("Hi", { model: "download:Qwen3-4B" })).status, 409);
  assert.equal(sent.model.length, before);
});

test("a damaged chat reference never reaches the fixed server, and a model name alone is not a connection", async () => {
  const before = sent.model.length;
  assert.equal((await app.call("POST", "/api/chat", { model: "api:broken:test", messages: [{ role: "user", content: "Private" }] })).status, 409);
  assert.equal(sent.model.length, before);
  const lost = await start({ MODEL_URL: "" });
  try {
    assert.equal((await (await lost.call("GET", "/api/info")).json()).model, "");
  } finally {
    await lost.stop();
  }
});

test("several connections side by side, each with its own key and abilities", async () => {
  const provider = await startProvider();
  // Without anything in .env, the app starts too.
  const clean = await start({ MODEL_URL: "", MODEL_NAME: "", MODEL_IMAGES: "", KNOWLEDGE_DIR: "", WEB_SEARCH_URL: "" });
  const url = provider.url + "/v1";
  const list = async () => (await (await clean.call("GET", "/api/models")).json()).connections;
  try {
    assert.deepEqual(await list(), []);
    const wrong = await clean.call("POST", "/api/connections", { name: "Cloud", url, key: "wrong" });
    assert.equal(wrong.status, 422);
    assert.match(await wrong.text(), /key was not accepted/);
    for (const bad of ["ftp://x/v1", "nonsense", "http://api.example.com/v1", "https://user:pass@example.com/v1", "https://example.com/v1?key=1"]) {
      assert.equal((await clean.call("POST", "/api/connections", { url: bad })).status, 400, bad);
    }
    assert.equal((await clean.call("POST", "/api/connections", new TextEncoder().encode(JSON.stringify({ url, key: "secret-key" })), "https://other.example")).status, 403);
    assert.deepEqual(await list(), []);

    const { id } = await (await clean.call("POST", "/api/connections", { name: "Cloud", url: url + "/", key: "secret-key" })).json();
    assert.deepEqual((await list()).map((c: any) => [c.id, c.name]), [[id, "Cloud"]]);
    const { models } = await (await clean.call("GET", `/api/models/${id}`)).json();
    assert.deepEqual(models.map((m: any) => [m.id, m.budget, m.images]), [["big", 196000, true], ["text-only", 28000, false]]);
    for (const path of ["/api/models", `/api/models/${id}`, "/api/info"]) assert.doesNotMatch(await (await clean.call("GET", path)).text(), /secret-key/);

    const ask = (model: string) => clean.call("POST", "/api/chat", { model, messages: [{ role: "user", content: "Hello" }] });
    const before = sent.model.length;
    const answer = await read(await ask(`api:${id}:big`));
    assert.equal(textIn(answer), "Answer from big.");
    assert.deepEqual(answer[0], { type: "model", name: "big" });
    assert.ok(provider.received.at(-1)!.body.tools);
    // The provider refuses tools for this one, so the question is asked again without them.
    assert.equal(textIn(await read(await ask(`api:${id}:text-only`))), "Answer from text-only.");
    assert.equal(provider.received.at(-1)!.body.tools, undefined);
    // From now on, this is known.
    const asked = provider.received.length;
    await (await ask(`api:${id}:text-only`)).text();
    assert.equal(provider.received.length, asked + 1);
    assert.match(await (await ask(`api:${id}:broke`)).text(), /credit limit/);
    const image = { role: "user", content: [{ type: "image_url", image_url: { url: "data:image/jpeg;base64,AAAA" } }] };
    assert.equal((await clean.call("POST", "/api/chat", { model: `api:${id}:text-only`, messages: [image] })).status, 415);
    const written = await read(await clean.call("POST", "/api/chat", { model: `api:${id}:big`, messages: [{ role: "user", content: "REPEATED" }] }));
    const file = written.filter((event) => event.type === "file");
    assert.deepEqual([file.map((event) => event.add).join(""), file[0].title, file.at(-1).isDone, new Set(file.map((event) => event.id)).size], ["One two", "List", true, 1]);
    const thought = await read(await clean.call("POST", "/api/chat", { model: `api:${id}:big`, messages: [{ role: "user", content: "THINK" }] }));
    assert.deepEqual(thought.slice(1), [
      { type: "thinking", text: "Hm. " }, { type: "thinking", text: "Yes." }, { type: "text", text: "Done." },
      { type: "usage", usage: { input: 7, output: 3 } }, { type: "done" },
    ]);
    const silent = await clean.call("POST", "/api/chat", { model: `api:${id}:big`, messages: [{ role: "user", content: "SILENT" }] });
    assert.match(await silent.text(), /did not write an answer/);
    // An error in the middle is explained instead of just breaking the connection, without repeating the provider.
    const failed = await read(await clean.call("POST", "/api/chat", { model: `api:${id}:big`, messages: [{ role: "user", content: "BREAK" }] }));
    assert.deepEqual([textIn(failed), failed.at(-1)], ["Half ", { type: "error", message: "The model is not available right now." }]);
    assert.equal(sent.model.length, before);

    assert.equal((await clean.call("DELETE", `/api/connections/${id}`)).status, 204);
    const count = provider.received.length;
    assert.equal((await ask(`api:${id}:big`)).status, 409);
    for (const lost of ["big", "api:broken:big"]) assert.equal((await ask(lost)).status, 409);
    assert.equal(provider.received.length, count);
  } finally {
    await clean.stop();
    provider.close();
  }
});
