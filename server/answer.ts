// An answer consists of parts. The server sends them as events, one JSON object per line, and the
// interface puts them together, see web/answer.ts. The parts are also what is stored with the chat.

export type FoundFile = { id: string; name: string; places: string[] };
export type FoundPage = { title: string; url: string };

/** A step the app has carried out for the model. A new tool gets a line of its own here. */
export type ToolPart = { type: "tool"; id: string; state: "running" | "done" | "failed"; words: string } & (
  | { name: "search_company_knowledge"; files: FoundFile[] }
  | { name: "search_web"; pages: FoundPage[] }
);

/** A file the model has created. The content is Markdown, for a table a Markdown table. */
export type FilePart = { type: "file"; id: string; kind: "document" | "table"; title: string; content: string; isDone: boolean };

export type AnswerPart = { type: "text" | "thinking"; text: string } | FilePart | ToolPart;

export type Usage = { input: number; output: number };

export type AnswerEvent =
  /** Continues the last part if it is of the same type. */
  | { type: "text" | "thinking"; text: string }
  /** add continues the content of the file with this id. */
  | (Omit<FilePart, "content"> & { add: string })
  /** Replaces the step with the same id. */
  | ToolPart
  | { type: "model"; name: string }
  | { type: "usage"; usage: Usage }
  | { type: "error"; message: string }
  /** Without this at the end, the answer is incomplete. */
  | { type: "done" };

/** Checks an answer before it is stored. A damaged one could otherwise never be displayed again. */
export function isAnswer(answer: any) {
  const isText = (...values: unknown[]) => values.every((value) => typeof value === "string");
  const isPart = (part: any) => {
    if (part?.type === "text" || part?.type === "thinking") return isText(part.text);
    if (part?.type === "file") return isText(part.id, part.title, part.content) && ["document", "table"].includes(part.kind) && typeof part.isDone === "boolean";
    if (part?.type !== "tool" || !isText(part.id, part.words) || !["running", "done", "failed"].includes(part.state)) return false;
    if (part.name === "search_web") return Array.isArray(part.pages) && part.pages.every((page: any) => isText(page?.title, page?.url));
    return part.name === "search_company_knowledge" && Array.isArray(part.files) && part.files.every((file: any) => isText(file?.id, file?.name) && Array.isArray(file.places) && isText(...file.places));
  };
  const { parts, model = "", usage = { input: 0, output: 0 } } = answer ?? {};
  return Array.isArray(parts) && parts.every(isPart) && isText(model) && Number.isFinite(usage?.input) && Number.isFinite(usage?.output);
}

/** What a provider sends as a piece of the answer. Thinking has no fixed place, everyone does it differently. */
export function readDelta(delta: any, splitter: ReturnType<typeof thinkingSplitter>): AnswerEvent[] {
  const thinking = delta?.reasoning_content || delta?.reasoning;
  const events: AnswerEvent[] = typeof thinking === "string" && thinking ? [{ type: "thinking", text: thinking }] : [];
  if (typeof delta?.content === "string") return [...events, ...splitter(delta.content)];
  // Mistral sends a list as soon as a model thinks.
  for (const part of Array.isArray(delta?.content) ? delta.content : []) {
    if (part?.text && typeof part.text === "string") events.push({ type: "text", text: part.text });
    for (const { text } of Array.isArray(part?.thinking) ? part.thinking : []) if (text && typeof text === "string") events.push({ type: "thinking", text });
  }
  return events;
}

/** Some servers leave the thinking in the text: <think>…</think> at the very beginning. */
export function thinkingSplitter() {
  const [START, END] = ["<think>", "</think>"];
  let state: "start" | "thinking" | "gap" | "text" = "start";
  let waiting = "";
  return (piece: string, isLast = false): AnswerEvent[] => {
    waiting += piece;
    const events: AnswerEvent[] = [];
    const add = (type: "text" | "thinking", text: string) => text && events.push({ type, text });
    if (state === "start") {
      const beginning = waiting.trimStart();
      // It could still become a tag.
      if (!isLast && beginning.length < START.length && START.startsWith(beginning)) return [];
      state = beginning.startsWith(START) ? "thinking" : "text";
      if (state === "thinking") waiting = beginning.slice(START.length);
    }
    if (state === "thinking") {
      const end = waiting.indexOf(END);
      if (end >= 0) {
        add("thinking", waiting.slice(0, end));
        waiting = waiting.slice(end + END.length);
        state = "gap";
      } else {
        // The end tag can arrive in pieces too.
        let keep = isLast ? 0 : END.length - 1;
        while (keep > 0 && !waiting.endsWith(END.slice(0, keep))) keep--;
        add("thinking", waiting.slice(0, waiting.length - keep));
        waiting = waiting.slice(waiting.length - keep);
        return events;
      }
    }
    // Blank lines between the thinking and the answer belong to neither.
    if (state === "gap") waiting = waiting.trimStart();
    if (waiting) state = "text";
    add("text", waiting);
    waiting = "";
    return events;
  };
}
