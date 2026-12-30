import type { Attachment, ChatModelAdapter } from "@assistant-ui/react";
import type { AnswerEvent } from "../server/answer.ts";
import { addEvent, type Answer, enqueue, take, toContent, waitingLength } from "./answer.ts";
import { type Part, sourceReminder, textOf, toAttachment, toParts } from "./files.ts";
import type { Model } from "./models.ts";
import { loadProject, loadProjectFile } from "./projectStore.ts";

type Message = { role: "user" | "assistant"; content: Part[] };

type Chat = {
  model: () => Pick<Model, "ref" | "images">;
  /** Fetches the original of a file from this chat. */
  load: (file: Attachment) => Promise<Blob | undefined>;
  /** Project and assistant the chat belongs to. */
  home: () => Promise<{ project?: string; assistant?: string }>;
};

/** Asks our server and delivers the answer piece by piece, each time everything so far. */
export const createModel = ({ load, home, model }: Chat): ChatModelAdapter => ({
  async *run({ messages, abortSignal, runConfig }) {
    const { ref, images } = model();
    const seesImages = images !== false;
    // Fresh every time, so that an older chat also knows the project's current files.
    const { project: id, assistant } = await home();
    const attachments = id ? (await loadProject(id)).files.map(toAttachment) : [];
    const projectFiles = await toParts({ role: "user", content: [], attachments }, (file) => loadProjectFile(id!, file.id), seesImages);

    const chat: Message[] = [];
    for (const message of messages) {
      const content = await toParts(message, load, seesImages);
      if (content.length === 0 || message.role === "system") continue;
      // If a question went unanswered, two questions follow each other. Some models reject that.
      const last = chat.at(-1);
      if (last?.role === message.role) last.content.push({ type: "text", text: "\n\n" }, ...content);
      else chat.push({ role: message.role, content });
    }
    chat[0]!.content.unshift(...projectFiles);
    chat.at(-1)!.content.push({ type: "text", text: sourceReminder([{ attachments }, ...messages]) });

    // Only what was typed. The search terms that leave the app are made from this.
    const web = runConfig.custom?.web ? messages.filter((m) => m.role === "user").slice(-3).map(textOf) : undefined;

    const response = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: ref || undefined, messages: chat.map(({ role, content }) => ({ role, content: simplify(content) })), project: id, assistant, question: textOf(messages.at(-1)), web }),
      signal: abortSignal,
    }).catch((error) => {
      throw abortSignal.aborted ? error : new Error("The server is not available right now.");
    });
    if (!response.ok || !response.body) throw new Error(await response.text());

    for await (const { parts, ...custom } of calmly(response.body.pipeThrough(new TextDecoderStream()), abortSignal)) {
      yield { content: toContent(parts), metadata: { custom } };
    }
  },
});

/** Without images, plain text is enough. Every model understands that. */
function simplify(content: Part[]) {
  return content.every((part) => part.type === "text") ? content.map((part) => part.text).join("") : content;
}

/** The model writes faster than people read. We collect the events and show whole words at a calm pace. */
async function* calmly(stream: ReadableStream<string>, signal: AbortSignal) {
  const waiting: AnswerEvent[] = [];
  let isOpen = true;
  let answer: Answer = { parts: [] };

  const read = async () => {
    const reader = stream.getReader();
    let line = "";
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) return;
        const lines = (line + value).split("\n");
        line = lines.pop()!;
        for (const json of lines) enqueue(waiting, JSON.parse(json));
      }
    } finally {
      // Also ends the request after an error, so that the model does not go on writing for nobody.
      reader.cancel().catch(() => {});
    }
  };
  // Whether the answer is complete, only its last event tells.
  read().catch(() => {}).finally(() => (isOpen = false));

  while (true) {
    signal.throwIfAborted();
    const isLast = !isOpen;
    // The more is waiting, the bigger the step, so that long answers do not fall behind.
    // In a hidden tab the browser slows down our pace, so there we show everything at once.
    const step = document.hidden ? Infinity : Math.max(12, waitingLength(waiting) / 40);
    const events = take(waiting, step, isOpen);
    answer = events.reduce(addEvent, answer);
    if (events.length > 0) yield answer;
    const end = events.at(-1);
    if (end?.type === "done") return;
    if (end?.type === "error") throw new Error(end.message);
    if (isLast && waiting.length === 0) throw new Error("The answer was interrupted and is incomplete.");
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
}
