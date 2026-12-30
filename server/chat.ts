import type { Context } from "hono";
import OpenAI, { APIError } from "openai";
import type { ChatCompletionMessageParam } from "openai/resources";
import { type AnswerEvent, readDelta, thinkingSplitter, type Usage } from "./answer.ts";
import { findAssistant } from "./assistants.ts";
import { type Abilities, defaultModel, findModel, isLocked, isModelId, rememberNoTools, toClient } from "./connections.ts";
import { documentWriter, instructions, queryInstructions, searchTool, toFiles, toResult, tools, toWebResult } from "./documents.ts";
import { first, hasKnowledge, searchKnowledge } from "./knowledge.ts";
import { acquire } from "./local.ts";
import { findProject } from "./projects.ts";
import { hasWeb, searchWeb, WebError } from "./web.ts";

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

/** Writes the answer event by event. If the model wants to search, it gets the results and keeps writing. */
async function* answer(client: OpenAI, model: string, messages: ChatCompletionMessageParam[], question: string, webQuestions: string[], useTools: boolean, canSearch: boolean, withoutTools: () => string, signal: AbortSignal): AsyncGenerator<AnswerEvent> {
  if (webQuestions.length > 0) {
    const query = await toQuery(client, model, webQuestions, signal);
    const step = { type: "tool", id: "web", name: "search_web", words: query } as const;
    yield { ...step, state: "running", pages: [] };
    const pages = await searchWeb(query, signal);
    yield { ...step, state: "done", pages: pages.map(({ title, url }) => ({ title, url })) };
    const last = messages.at(-1)!;
    const found = { type: "text" as const, text: toWebResult(query, pages) };
    const content = typeof last.content === "string" ? last.content + found.text : [...((last.content as Part[]) ?? []), found];
    messages = [...messages.slice(0, -1), { role: "user", content }];
  }

  const known = new Set<number>();
  const usage: Usage = { input: 0, output: 0 };
  let files = 0;
  const titles = new Set<string>();
  let isEmpty = true;
  for (let searches = 1; ; searches++) {
    const ask = () => client.chat.completions.create(
      { model, messages, tools: !useTools ? undefined : canSearch ? [searchTool, ...tools] : tools, stream: true },
      { signal },
    );
    const chunks = await ask().catch((error) => {
      // Most servers do not say beforehand that a model cannot use tools. Then it just answers without them.
      if (!useTools || !(error instanceof APIError) || !/tool|function/i.test(error.message)) throw error;
      useTools = canSearch = false;
      messages = [{ role: "system", content: withoutTools() }, ...messages.slice(1)];
      return ask();
    });
    let text = "";
    // Some models want to see their own thinking again after a search, in the field they sent it in.
    const thinking: Record<string, string> = {};
    const splitter = thinkingSplitter();
    let request: Usage = { input: 0, output: 0 };
    let search: { id: string; args: string; extra: object } | undefined;
    let write: ReturnType<typeof documentWriter> | undefined;
    let current: { index?: number; id?: string } | undefined;
    const keep = (event: AnswerEvent) => {
      if (event.type === "text") text += event.text;
      if (event.type === "file") titles.add(event.title);
      if (event.type === "text" || event.type === "file") isEmpty = false;
      return event;
    };
    for await (const chunk of chunks) {
      const choice = chunk.choices[0];
      const delta: any = choice?.delta;
      for (const event of readDelta(delta, splitter)) {
        yield keep(event);
      }
      for (const field of ["reasoning_content", "reasoning"]) if (delta?.[field] && typeof delta[field] === "string") thinking[field] = (thinking[field] ?? "") + delta[field];
      // Some repeat this in every piece, always with the total of this request.
      if (chunk.usage) request = { input: chunk.usage.prompt_tokens ?? 0, output: chunk.usage.completion_tokens ?? 0 };
      for (const { index, type: _, id, function: call, ...extra } of choice?.delta?.tool_calls ?? []) {
        // Some providers repeat the name in every piece, others give all calls the same index.
        if (call?.name && (!current || index !== current.index || (id && id !== current.id))) {
          current = { index, id };
          for (const event of write?.("", true) ?? []) yield keep(event);
          write = undefined;
          // Several searches at once become one.
          if (call.name === searchTool.function.name) search ??= { id: id || "search001", args: "", extra };
          else if (tools.some((tool) => tool.function.name === call.name)) write = documentWriter(call.name, `file${++files}`);
        }
        if (write) {
          for (const event of write(call?.arguments ?? "")) yield keep(event);
        } else if (search) search.args += call?.arguments ?? "";
      }
      if (choice?.finish_reason === "length") throw new NoRoomError();
    }
    for (const event of [...splitter("", true), ...(write?.("", true) ?? [])]) yield keep(event);
    usage.input += request.input;
    usage.output += request.output;
    if (!search) {
      if (isEmpty) throw new EmptyError();
      if (usage.output) yield { type: "usage", usage };
      return;
    }

    const words = [...search.args.matchAll(/"search_terms"\s*:\s*("(?:[^"\\]|\\.)*")/g)].map((m) => JSON.parse(m[1]!)).join(", ");
    const step = { type: "tool", id: `search${searches}`, name: "search_company_knowledge", words: words.replace(/\s+/g, " ").trim() } as const;
    yield { ...step, state: "running", files: [] };
    // Measured: the model's own terms hit only every other time, together with the wording of the question almost always.
    const passages = await searchKnowledge(`${question}\n${words}`, signal);
    const isNew = passages.some((p) => !known.has(p.passage));
    passages.forEach((p) => known.add(p.passage));
    // Once the model finds nothing new, it should answer instead of repeating the same search.
    canSearch = isNew && searches < MAX_SEARCHES;
    yield { ...step, state: "done", files: toFiles(passages) };
    messages = [
      ...messages,
      // Some providers sign their calls in a field of their own and want it back unchanged.
      { ...thinking, role: "assistant", content: text || null, tool_calls: [{ ...search.extra, id: search.id, type: "function", function: { name: searchTool.function.name, arguments: JSON.stringify({ search_terms: words }) } }] },
      { role: "tool", tool_call_id: search.id, content: toResult(passages) + (titles.size ? `\n\n(You have already created these files, do not create them again: ${[...titles].join(", ")})` : "") },
    ];
  }
}

/**
 * Turns the typed questions into a search query. This is a separate step on purpose:
 * what is written in files, in company knowledge or on other websites can never leave the app as a search term.
 */
async function toQuery(client: OpenAI, model: string, questions: string[], signal: AbortSignal) {
  // Every search engine understands a short question. Rewording would only add the model's outdated knowledge.
  if (questions.length === 1 && questions[0]!.length <= 120) return questions[0]!.replace(/\s+/g, " ").trim();
  const content = questions.length === 1 ? questions[0]! : `Earlier questions:\n${questions.slice(0, -1).join("\n")}\n\nLast question:\n${questions.at(-1)}`;
  const { choices } = await client.chat.completions.create(
    // No limit and no temperature: some providers reject one or the other.
    { model, messages: [{ role: "system", content: queryInstructions() }, { role: "user", content }] },
    { signal },
  );
  const query = choices[0]?.message.content?.trim().split("\n").at(-1)?.replace(/["“”]/g, "").trim();
  return (query || questions.at(-1)!).slice(0, 200);
}

export async function chat(c: Context) {
  const body = await c.req.json<{ model?: unknown; messages?: unknown; project?: unknown; assistant?: unknown; question?: unknown; web?: unknown }>().catch(() => null);
  const messages = body?.messages;
  if (!Array.isArray(messages) || messages.length === 0 || !messages.every(isMessage)) {
    return c.text("Invalid request.", 400);
  }

  const selected = body?.model === undefined ? defaultModel : body.model;
  if (!isModelId(selected)) return c.text("Choose a model to start chatting.", 400);
  const model = selected.trim();
  if (process.env.LOCAL_GGUF_ACTIVE === "true" && model !== defaultModel) return c.text("Only the open GGUF file is loaded.", 400);

  if (isLocked && model !== defaultModel) return c.text("Your company has chosen the model for this chat.", 403);

  const project = body?.project ? findProject(c, body.project) : undefined;
  if (body?.project && !project) return c.text("This project no longer exists.", 404);

  const assistant = body?.assistant ? await findAssistant(body.assistant) : undefined;
  if (body?.assistant && !assistant) return c.text("This assistant no longer exists. Please start a new chat.", 404);

  // If the browser closes the connection, the model stops computing too.
  const abort = new AbortController();
  c.req.raw.signal.addEventListener("abort", () => abort.abort());
  if (c.req.raw.signal.aborted) abort.abort();

  let local: Awaited<ReturnType<typeof acquire>> | undefined;
  let chosen: { client: OpenAI; model: string; abilities: Abilities } | undefined;
  if (model.startsWith("download:")) {
    try { local = await acquire(model.slice(9)); }
    catch { return c.text("Open Models and choose an available model again.", 409); }
    chosen = { client: toClient(local.env), model: local.env.name, abilities: { images: false } };
  } else {
    chosen = findModel(model);
    if (!chosen) return c.text("This connection was removed. Choose another model.", 409);
  }
  if (chosen.abilities.images === false && messages.some(({ content }) => Array.isArray(content) && content.some((p: Part) => p.type === "image_url"))) {
    local?.release();
    return c.text("This model cannot see images. Choose another one.", 415);
  }
  const useTools = chosen.abilities.tools !== false;
  try {
    const question = typeof body?.question === "string" ? body.question.slice(0, 1000) : "";
    // Only if the user has switched on web search for this question.
    const web = Array.isArray(body?.web) && body.web.every((q) => typeof q === "string") ? body.web.map((q) => q.slice(0, 1000)).filter((q) => q.trim()) : [];
    if (web.length > 0 && !hasWeb) { local?.release(); return c.text("Web search is switched off.", 403); }
    // A web search never searches company knowledge at the same time. So it stays clear where an answer comes from.
    const canSearch = useTools && hasKnowledge && web.length === 0 && assistant?.knowledge !== false;
    const hasFiles = messages.some(({ content }) => typeof content === "string" ? content.includes("<file name=") : content.some((p) => p.type === "text" && p.text.includes("<file name=")));
    const all = [{ role: "system", content: instructions({ project, assistant, canSearch, useTools, hasFiles }) }, ...messages.map(({ role, content }) => ({ role, content }) as Message)];
    const events = first(answer(chosen.client, chosen.model, all as ChatCompletionMessageParam[], question, web, useTools, canSearch, () => {
      rememberNoTools(model);
      return instructions({ project, assistant, canSearch: false, useTools: false, hasFiles });
    }, abort.signal));

    // Wait for the first event: if the model refuses, for example because the chat is too long, this is where we find out.
    let next = await events.next();

    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        const send = (event: AnswerEvent) => controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
        try {
          send({ type: "model", name: chosen.model });
          for (; !next.done; next = await events.next()) send(next.value);
          send({ type: "done" });
          controller.close();
        } catch (error) {
          // Nobody is listening any more after an abort.
          if (!abort.signal.aborted) {
            send({ type: "error", message: problemOf(error).message });
            controller.close();
          }
        } finally {
          // Also after an abort, otherwise the answer would count as unfinished.
          local?.release();
          await events.return(undefined).catch(() => {});
        }
      },
      cancel: () => abort.abort(),
    });
    return new Response(stream, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8" } });
  } catch (error) {
    local?.release();
    if (abort.signal.aborted) return c.body(null);
    const { message, status } = problemOf(error);
    return c.text(message, status);
  }
}

class NoRoomError extends Error {}
class EmptyError extends Error {}

/** What the user reads if something goes wrong. */
function problemOf(error: unknown): { message: string; status: 413 | 502 } {
  if (error instanceof WebError) return { message: error.message, status: 502 };
  if (error instanceof NoRoomError) return { message: "The model had no room left to finish the answer. Ask for a shorter one or start a new chat.", status: 413 };
  if (error instanceof EmptyError) return { message: "The model did not write an answer. Try again or choose another model.", status: 502 };
  if (/context/i.test((error as Error).message)) return { message: "This chat is too long for the model. Please start a new one.", status: 413 };
  const status = error instanceof APIError ? error.status : undefined;
  // Only the status. The message of a provider can repeat parts of the chat.
  console.error("No answer from the model:", status ?? (error as Error).name);
  return { message: explain(status), status: 502 };
}

function explain(status: number | undefined) {
  if (status === 401 || status === 403) return "The key for this model was not accepted. Check the connection under Models.";
  if (status === 402 || status === 429) return "The provider reports a usage or credit limit. Try again later or choose another model.";
  if (status === 404) return "This model is not available there. Choose another one.";
  if (status === 400 || status === 422) return "The model did not accept this request. Try another model.";
  return "The model is not available right now.";
}
