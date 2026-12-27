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

<document title="Minutes">
# Meeting

Everyone was there.
</document>

<table title="Costs">
| Item | Amount |
|---|---|
| Rent | 1200 |
| Electricity | 300 |
</table>

End of the answer.`;

const model: RequestListener = async (request, response) => {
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
    ? [{ tool_calls: [{ index: 0, id: "1", type: "function", function: { name: "search_company_knowledge", arguments: '{"search_terms":"vacation days"}' } }] }]
    : isSlow
      ? Array.from({ length: 200 }, (_, i) => ({ content: `word${i} ` }))
      : question.includes("EVERYTHING")
        ? [{ content: RICH }]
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
