import type { Context } from "hono";
import OpenAI from "openai";
import type { ChatCompletionMessageParam } from "openai/resources";
import { findAssistant } from "./assistants.ts";
import { documentWriter, instructions, searchNote, queryInstructions, searchTool, toResult, tools, toWebResult, webNote } from "./documents.ts";
import { first, hasKnowledge, searchKnowledge } from "./knowledge.ts";
import { findProject } from "./projects.ts";
import { hasWeb, searchWeb, WebError } from "./web.ts";

const { MODEL_URL, MODEL_NAME, MODEL_KEY } = process.env;
if (!MODEL_URL || !MODEL_NAME) throw new Error("MODEL_URL and MODEL_NAME are missing in the .env file.");

// Local models need no key, but the package insists on a value.
const client = new OpenAI({ baseURL: MODEL_URL, apiKey: MODEL_KEY || "lokal", maxRetries: 0 });

type Part = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };
type Message = { role: "user"; content: string | Part[] } | { role: "assistant"; content: string };

function isMessage(m: any): m is Message {
  if (m?.role !== "user" && m?.role !== "assistant") return false;
  return typeof m.content === "string" || (m.role === "user" && Array.isArray(m.content) && m.content.every(isPart));
}

/** Only images sent along. With an address, someone could make the model fetch other people's pages. */
function isPart(p: any): p is Part {
  if (p?.type === "text") return typeof p.text === "string";
  return p?.type === "image_url" && typeof p.image_url?.url === "string" && p.image_url.url.startsWith("data:image/jpeg;base64,");
}

/** How often the model may search per question. After that it has to answer. */
const MAX_SEARCHES = 3;

/** Writes the answer piece by piece. If the model wants to search, it gets the results and keeps writing. */
async function* answer(messages: ChatCompletionMessageParam[], question: string, webQuestions: string[], canSearch: boolean, signal: AbortSignal) {
  if (webQuestions.length > 0) {
    const query = await toQuery(webQuestions, signal);
    const pages = await searchWeb(query, signal);
    yield webNote(query, pages);
    const last = messages.at(-1)!;
    const found = { type: "text" as const, text: toWebResult(query, pages) };
    const content = typeof last.content === "string" ? last.content + found.text : [...((last.content as Part[]) ?? []), found];
    messages = [...messages.slice(0, -1), { role: "user", content }];
  }

  const known = new Set<number>();
  for (let searches = 1; ; searches++) {
    const chunks = await client.chat.completions.create(
      { model: MODEL_NAME!, messages, tools: canSearch ? [searchTool, ...tools] : tools, stream: true },
      { signal },
    );
    let text = "";
    let search: { id: string; args: string } | undefined;
    let write: ReturnType<typeof documentWriter> | undefined;
    for await (const chunk of chunks) {
      const choice = chunk.choices[0];
      text += choice?.delta?.content ?? "";
      yield choice?.delta?.content ?? "";
      for (const { id, function: call } of choice?.delta?.tool_calls ?? []) {
        // A name only appears at the start of a call. So the previous one is finished.
        if (call?.name) {
          yield write?.("", true) ?? "";
          write = undefined;
          // Several searches at once become one.
          if (call.name === searchTool.function.name) search ??= { id: id || "search", args: "" };
          else write = documentWriter(call.name);
        }
        if (write) yield write(call?.arguments ?? "");
        else if (search) search.args += call?.arguments ?? "";
      }
      if (choice?.finish_reason === "length") throw new Error("No room left for the answer");
    }
    yield write?.("", true) ?? "";
    if (!search) return;

    const words = [...search.args.matchAll(/"search_terms"\s*:\s*("(?:[^"\\]|\\.)*")/g)].map((m) => JSON.parse(m[1]!)).join(", ");
    // Measured: the model's own terms hit only every other time, together with the wording of the question almost always.
    const passages = await searchKnowledge(`${question}\n${words}`, signal);
    const isNew = passages.some((p) => !known.has(p.passage));
    passages.forEach((p) => known.add(p.passage));
    // Once the model finds nothing new, it should answer instead of repeating the same search.
    canSearch = isNew && searches < MAX_SEARCHES;
    if (isNew || searches === 1) yield searchNote(words, passages);
    messages = [
      ...messages,
      { role: "assistant", content: text, tool_calls: [{ id: search.id, type: "function", function: { name: searchTool.function.name, arguments: JSON.stringify({ search_terms: words }) } }] },
      { role: "tool", tool_call_id: search.id, content: toResult(passages) },
    ];
  }
}

/**
 * Turns the typed questions into a search query. This is a separate step on purpose:
 * what is written in files, in company knowledge or on other websites can never leave the building as a search term.
 */
async function toQuery(questions: string[], signal: AbortSignal) {
  // Every search engine understands a short question. Rewording would only add the model's outdated knowledge.
  if (questions.length === 1 && questions[0]!.length <= 120) return questions[0]!.replace(/\s+/g, " ").trim();
  const content = questions.length === 1 ? questions[0]! : `Earlier questions:\n${questions.slice(0, -1).join("\n")}\n\nLast question:\n${questions.at(-1)}`;
  const { choices } = await client.chat.completions.create(
    { model: MODEL_NAME!, messages: [{ role: "system", content: queryInstructions() }, { role: "user", content }], max_tokens: 200, temperature: 0 },
    { signal },
  );
  const query = choices[0]?.message.content?.trim().split("\n").at(-1)?.replace(/["“”]/g, "").trim();
  return (query || questions.at(-1)!).slice(0, 200);
}

export async function chat(c: Context) {
  const body = await c.req.json<{ messages?: unknown; project?: unknown; assistant?: unknown; question?: unknown; web?: unknown }>().catch(() => null);
  const messages = body?.messages;
  if (!Array.isArray(messages) || messages.length === 0 || !messages.every(isMessage)) {
    return c.text("Invalid request.", 400);
  }

  const project = body?.project ? findProject(c, body.project) : undefined;
  if (body?.project && !project) return c.text("This project no longer exists.", 404);

  const assistant = body?.assistant ? await findAssistant(body.assistant) : undefined;
  if (body?.assistant && !assistant) return c.text("This assistant no longer exists. Please start a new chat.", 404);

  // If the browser closes the connection, the model stops computing too.
  const abort = new AbortController();
  c.req.raw.signal.addEventListener("abort", () => abort.abort());

  try {
    const question = typeof body?.question === "string" ? body.question.slice(0, 1000) : "";
    // Only if the user has switched on web search for this question.
    const web = Array.isArray(body?.web) && body.web.every((q) => typeof q === "string") ? body.web.map((q) => q.slice(0, 1000)).filter((q) => q.trim()) : [];
    if (web.length > 0 && !hasWeb) return c.text("Web search is switched off.", 403);
    // A web search never searches company knowledge at the same time. So it stays clear where an answer comes from.
    const canSearch = hasKnowledge && web.length === 0 && assistant?.knowledge !== false;
    const all = [{ role: "system", content: instructions({ project, assistant, canSearch }) }, ...messages.map(({ role, content }) => ({ role, content }) as Message)];
    const pieces = first(answer(all as ChatCompletionMessageParam[], question, web, canSearch, abort.signal));

    // Wait for the first piece: if the model refuses, for example because the chat is too long, this is where we find out.
    let next = await pieces.next();

    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        try {
          for (; !next.done; next = await pieces.next()) if (next.value) controller.enqueue(encoder.encode(next.value));
          controller.close();
        } catch (error) {
          // Breaks the connection, so that half an answer does not pass as complete.
          controller.error(error);
        } finally {
          // Also after an abort, otherwise the answer would count as unfinished.
          await pieces.return(undefined).catch(() => {});
        }
      },
      cancel: () => abort.abort(),
    });
    return new Response(stream, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
  } catch (error) {
    const reason = (error as Error).message;
    if (error instanceof WebError) return c.text(reason, 502);
    if (/context/i.test(reason)) return c.text("This chat is too long for the model. Please start a new one.", 413);
    if (!abort.signal.aborted) console.error("Model not reachable:", reason);
    return c.text("The model is not available right now.", 502);
  }
}
