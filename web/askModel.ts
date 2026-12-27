import type { Attachment, ChatModelAdapter } from "@assistant-ui/react";
import { type Part, sourceReminder, splitAnswer, textOf, toAttachment, toParts } from "./files.ts";
import { loadProject, loadProjectFile } from "./projectStore.ts";

type Message = { role: "user" | "assistant"; content: Part[] };

type Chat = {
  /** Fetches the original of a file from this chat. */
  load: (file: Attachment) => Promise<Blob | undefined>;
  /** Project and assistant the chat belongs to. */
  home: () => Promise<{ project?: string; assistant?: string }>;
};

/** Asks our server and delivers the answer piece by piece, each time with all the text so far. */
export const createModel = ({ load, home }: Chat): ChatModelAdapter => ({
  async *run({ messages, abortSignal, runConfig }) {
    // Fresh every time, so that an older chat also knows the project's current files.
    const { project: id, assistant } = await home();
    const attachments = id ? (await loadProject(id)).files.map(toAttachment) : [];
    const projectFiles = await toParts({ role: "user", content: [], attachments }, (file) => loadProjectFile(id!, file.id));

    const chat: Message[] = [];
    for (const message of messages) {
      const content = await toParts(message, load);
      if (content.length === 0 || message.role === "system") continue;
      // If a question went unanswered, two questions follow each other. Some models reject that.
      const last = chat.at(-1);
      if (last?.role === message.role) last.content.push({ type: "text", text: "\n\n" }, ...content);
      else chat.push({ role: message.role, content });
    }
    chat[0]!.content.unshift(...projectFiles);
    chat.at(-1)!.content.push({ type: "text", text: sourceReminder([{ attachments }, ...messages]) });

    // Only what was typed. The search terms that leave the building are made from this.
    const web = runConfig.custom?.web ? messages.filter((m) => m.role === "user").slice(-3).map(textOf) : undefined;

    const response = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: chat.map(({ role, content }) => ({ role, content: simplify(content) })), project: id, assistant, question: textOf(messages.at(-1)), web }),
      signal: abortSignal,
    }).catch((error) => {
      throw abortSignal.aborted ? error : new Error("The server is not available right now.");
    });
    if (!response.ok || !response.body) throw new Error(await response.text());

    for await (const text of calmly(response.body.pipeThrough(new TextDecoderStream()), abortSignal)) {
      yield { content: splitAnswer(text) };
    }
  },
});

/** Without images, plain text is enough. Every model understands that. */
function simplify(content: Part[]) {
  return content.every((part) => part.type === "text") ? content.map((part) => part.text).join("") : content;
}

/** The model writes faster than people read. We collect the text and show whole words at a calm pace. */
async function* calmly(stream: ReadableStream<string>, signal: AbortSignal) {
  let received = "";
  let shown = 0;
  let state = "running" as "running" | "done" | "broken";

  const read = async () => {
    const reader = stream.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) return;
      received += value;
    }
  };
  read().then(() => (state = "done"), () => (state = "broken"));

  while (true) {
    signal.throwIfAborted();
    const waiting = received.length - shown;
    if (waiting > 0) {
      // The more is waiting, the bigger the step, so that long answers do not fall behind.
      // In a hidden tab the browser slows down our pace, so there we show everything at once.
      const step = document.hidden ? waiting : Math.max(12, waiting / 40);
      let end = Math.min(received.length, Math.ceil(shown + step));
      // Only up to the last space, so that no half word appears.
      if (end < received.length || state === "running") end = lastSpace(received, shown, end) ?? (state === "running" ? shown : received.length);
      if (end > shown) {
        shown = end;
        yield received.slice(0, shown);
      }
    } else if (state === "done") {
      return;
    } else if (state === "broken") {
      throw new Error("The answer was interrupted and is incomplete.");
    }
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
}

/** End of the last whole word. If not even the first one fits, such as a long link, then the end of that one. */
function lastSpace(text: string, from: number, to: number) {
  for (let i = to; i > from; i--) if (/\s/.test(text[i - 1]!)) return i;
  const next = text.slice(to).search(/\s/);
  return next < 0 ? undefined : to + next + 1;
}
