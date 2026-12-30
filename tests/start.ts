import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Starts our server with an empty data folder of its own. Model and search service are simulated:
// this keeps the tests fast and always the same, and they touch neither real chats nor the internet.

/** What our server has sent to the model and to the web search. */
export const sent = { model: [] as any[], web: [] as string[] };

async function listen(handler: RequestListener) {
  const server = createServer(handler).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => (server.closeAllConnections(), server.close()) };
}

/** An answer with everything the interface can display. */
const RICH = `## Overview

**Important:** This is in the quote [quote.pdf, Page 2], this is not [invented.pdf, Page 9].

More in the [full quote](quote.pdf, Page 1 and 2).

| Item | Amount |
|---|---|
| Rent | 1,200 |

\`\`\`js
const sum = 1 + 2;
\`\`\`

End of the answer.`;

const createFile = (index: number, name: string, args: object) => ({ tool_calls: [{ index, id: `file${index}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
const FILES = [
  createFile(0, "create_document", { title: "Minutes", content: "# Meeting\n\nEveryone was there." }),
  createFile(1, "create_table", { title: "Costs", columns: ["Item", "Amount"], rows: [["Rent", "1200"], ["Electricity", "300"]], totals: [] }),
];

const model: RequestListener = async (request, response) => {
  if (request.url === "/v1/models") {
    response.setHeader("Content-Type", "application/json");
    return response.end(JSON.stringify({ data: [{ id: "test" }, { id: "second-model" }, { id: "test" }] }));
  }
  if (request.url !== "/v1/chat/completions") return response.writeHead(404).end();
  let text = "";
  for await (const chunk of request) text += chunk;
  const body = JSON.parse(text);
  sent.model.push(body);
  if (!body.stream) {
    response.setHeader("Content-Type", "application/json");
    return response.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "search words from the model" } }] }));
  }
  if (JSON.stringify(body.messages).includes("TOO LONG")) return response.writeHead(400).end("context length exceeded");

  const canSearch = body.tools?.some((tool: any) => tool.function.name === "search_company_knowledge");
  const wantsSearch = canSearch && JSON.stringify(body.messages.at(-1)).includes("vacation") && body.messages.at(-1).role === "user";
  const question = JSON.stringify(body.messages.at(-1));
  const isSlow = question.includes("SLOWLY");
  const deltas = wantsSearch
    ? [{ tool_calls: [{ index: 0, id: "1", type: "function", extra_content: { signature: "signed" }, function: { name: "search_company_knowledge", arguments: '{"search_terms":"vacation days"}' } }] }]
    : isSlow
      ? Array.from({ length: 200 }, (_, i) => ({ content: `word${i} ` }))
      : question.includes("EVERYTHING")
        ? [{ content: RICH }, ...FILES]
        : question.includes("PONDER")
          ? [{ reasoning_content: "First I count the legs." }, { content: "It is a spider." }]
        : [{ content: "This is " }, { content: "the answer." }];
  response.setHeader("Content-Type", "text/event-stream");
  for (const delta of deltas) {
    if (response.destroyed) return;
    response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta }] })}\n\n`);
    if (isSlow) await new Promise((resolve) => setTimeout(resolve, 50));
  }
  response.end("data: [DONE]\n\n");
};

const webSearch: RequestListener = (request, response) => {
  sent.web.push(new URL(request.url!, "http://x").searchParams.get("q")!);
  const results = [
    { title: "First page", url: "https://example.org/a", content: "Excerpt A" },
    { title: "Dangerous", url: "javascript:alert(1)", content: "Excerpt B" },
  ];
  response.setHeader("Content-Type", "application/json");
  response.end(JSON.stringify({ results }));
};

/** A cloud provider that wants a key, describes its models like OpenRouter, and has one model without tools. */
export async function startProvider() {
  const received: { path: string; key?: string; body?: any }[] = [];
  const provider = await listen(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    received.push({ path: request.url!, key: request.headers.authorization, body: text && JSON.parse(text) });
    if (request.headers.authorization !== "Bearer secret-key") return response.writeHead(401).end("{}");
    response.setHeader("Content-Type", "application/json");
    if (request.url === "/v1/models") {
      return response.end(JSON.stringify({ data: [
        { id: "big", context_length: 200000, architecture: { input_modalities: ["text", "image"] }, supported_parameters: ["tools"] },
        { id: "text-only", context_length: 32000, architecture: { input_modalities: ["text"] } },
        { id: "searcher", type: "embeddings" },
        { id: "text-embedding-3" },
      ] }));
    }
    if (request.url !== "/v1/chat/completions") return response.writeHead(404).end("{}");
    const { model, tools } = JSON.parse(text);
    if (model === "text-only" && tools) return response.writeHead(400).end(JSON.stringify({ error: { message: "text-only does not support tools" } }));
    if (model === "broke") return response.writeHead(429).end(JSON.stringify({ error: { message: "quota" } }));
    response.setHeader("Content-Type", "text/event-stream");
    // Repeats the name of the tool in every piece, as some providers do.
    if (text.includes("REPEATED") && tools) {
      const pieces = ['{"title":"List",', '"content":"One ', 'two"}'];
      return response.end(pieces.map((part) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "a", type: "function", function: { name: "create_document", arguments: part } }] } }] })}\n\n`).join("") + "data: [DONE]\n\n");
    }
    const piece = (delta: object, more = {}) => `data: ${JSON.stringify({ choices: [{ index: 0, delta }], ...more })}\n\n`;
    // Thinking in both forms that exist: in a field of its own and, like Mistral, as a list.
    if (text.includes("THINK")) {
      return response.end(piece({ reasoning_content: "Hm. " }) + piece({ content: [{ type: "thinking", thinking: [{ type: "text", text: "Yes." }] }] }) + piece({ content: "Done." }, { usage: { prompt_tokens: 7, completion_tokens: 3 } }) + "data: [DONE]\n\n");
    }
    if (text.includes("SILENT")) return response.end("data: [DONE]\n\n");
    if (text.includes("BREAK")) {
      response.write(piece({ content: "Half " }));
      return setTimeout(() => response.destroy(), 100);
    }
    response.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: `Answer from ${model}.` } }] })}\n\ndata: [DONE]\n\n`);
  });
  return { ...provider, received };
}

export async function start(settings: Record<string, string> = {}) {
  const data = await mkdtemp(join(tmpdir(), "own-gpt-test-"));
  const [fakeModel, fakeWeb] = await Promise.all([listen(model), listen(webSearch)]);
  const server = spawn(process.execPath, ["server/index.ts"], {
    env: {
      // Not your own .env, otherwise the result would depend on the computer.
      SystemRoot: process.env.SystemRoot,
      TEMP: process.env.TEMP,
      PATH: process.env.PATH,
      PORT: "0",
      DATA_DIR: data,
      MODEL_URL: `${fakeModel.url}/v1`,
      MODEL_NAME: "test",
      MODEL_IMAGES: "true",
      WEB_SEARCH_URL: fakeWeb.url,
      KNOWLEDGE_DIR: "examples/knowledge",
      ASSISTANTS_DIR: "examples/assistants",
      ...settings,
    },
  });
  let log = "";
  server.stderr.on("data", (part) => (log += part));
  const url = await new Promise<string>((resolve, reject) => {
    server.stdout.on("data", (part) => {
      const [address] = String(part).match(/http:\S+/) ?? [];
      if (address) resolve(address);
    });
    server.once("exit", () => reject(new Error(`Server does not start:\n${log}`)));
  });

  const call = (method: string, path: string, body?: unknown, origin = url) =>
    fetch(url + path, {
      method,
      headers: { origin, ...(body instanceof FormData || body instanceof Uint8Array || !body ? {} : { "content-type": "application/json" }) },
      body: body instanceof FormData || body instanceof Uint8Array ? (body as BodyInit) : body ? JSON.stringify(body) : undefined,
    });

  return {
    url,
    data,
    call,
    log: () => log,
    upload(name: string, bytes: Uint8Array, path = "/api/files") {
      const form = new FormData();
      form.append("file", new File([bytes as BlobPart], name));
      return call("POST", path, form);
    },
    async stop() {
      const exit = new Promise((resolve) => server.once("exit", resolve));
      server.kill();
      await exit;
      fakeModel.close();
      fakeWeb.close();
      await rm(data, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}
