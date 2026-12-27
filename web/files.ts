import type { Attachment, AttachmentAdapter, CompleteAttachment, PendingAttachment, ThreadMessage } from "@assistant-ui/react";
import { imagesOf } from "./images.ts";

/**
 * What is stored with the message. The original is on the server under the same id.
 * images lists the places the model gets as an image, for example "Page 2". Empty means: the whole file.
 */
export type StoredFile = { id: string; name: string; info: string; text: string; images: string[] };

export const isPicture = (name: string) => /\.(png|jpe?g|jfif|webp|gif)$/i.test(name);

const MAX_MEGABYTES = 50;

/** Checks the size before uploading. Otherwise the server stops halfway and the browser only reports a dead connection. */
export const sizeProblem = (file: File) =>
  file.size > MAX_MEGABYTES * 1024 * 1024 ? `Too large. The limit is ${MAX_MEGABYTES} MB.` : undefined;

/** Sends a file to the server to be read. */
export const fileReader: AttachmentAdapter = {
  // The server checks the format, so that every rejection is explained next to the file itself.
  accept: "*",
  async *add({ file }) {
    const attachment = { id: crypto.randomUUID(), type: "file", name: file.name, file };
    const tooBig = sizeProblem(file);
    if (tooBig) {
      yield { ...attachment, status: { type: "incomplete", reason: "error", message: tooBig } };
      return;
    }
    yield { ...attachment, status: { type: "running", reason: "uploading", progress: 0 } };

    const body = new FormData();
    body.append("file", file);
    const response = await fetch("/api/files", { method: "POST", body }).catch(() => undefined);
    if (response?.ok) {
      const document = await response.json();
      const content = toContent(document);
      if (isPicture(file.name)) {
        // Try it right away, so that a broken image shows up here and not only with the question.
        const isBroken = await imagesOf(attachment.id, document.images, async () => file).then(() => false, () => true);
        if (isBroken) {
          yield { ...attachment, status: { type: "incomplete", reason: "error", message: "Not readable. The image may be damaged." } };
          return;
        }
      }
      yield { ...attachment, content, status: { type: "requires-action", reason: "composer-send" } };
    } else {
      const message = (await response?.text()) || "The server is not available right now.";
      yield { ...attachment, status: { type: "incomplete", reason: "error", message } };
    }
  },
  send: async (attachment: PendingAttachment) => ({
    ...attachment,
    content: attachment.content ?? [],
    status: { type: "complete" },
  }),
  remove: async () => {},
};

const toContent = ({ info, text, images = [] }: Pick<StoredFile, "info" | "text"> & { images?: string[] }) => [
  { type: "text" as const, text },
  { type: "data" as const, name: "info", data: info },
  { type: "data" as const, name: "images", data: images },
];

export const toAttachment = (file: StoredFile, index: number): CompleteAttachment => ({
  // Files from earlier versions have no id and no original.
  id: file.id ?? String(index),
  type: "file",
  name: file.name,
  content: toContent(file),
  status: { type: "complete" },
});

export function toFile({ id, name, content = [] }: Attachment): StoredFile {
  const text = content.find((part) => part.type === "text")?.text ?? "";
  const data = (key: string) => content.find((part) => part.type === "data" && part.name === key) as { data: any } | undefined;
  return { id, name, info: data("info")?.data ?? "", text, images: data("images")?.data ?? [] };
}

/** A file the model has created. */
export type CreatedFile = { kind: "document" | "table"; title: string; content: string; isDone: boolean };

/** A search in company knowledge and what it found. */
export type Search = { words: string; files: { id: string; name: string; places: string[] }[] };

/** A web search. [Web 1] in the answer means the first page. */
export type WebSearch = { words: string; pages: { title: string; url: string }[] };

/** Splits an answer into text, searches and created files. documents.ts defines how the server writes them. */
export function splitAnswer(answer: string) {
  // A tag that has only half arrived, such as <document, should not be visible.
  const text = answer.replace(/\n*<\/?(?:d|do|doc|docu|docum|docume|documen|t|ta|tab|tabl|s|se|sea|sear|searc|w|we|web|webs|webse|websea|websear|websearc|(?:document|table|search|websearch)[^>\n]*)?$/, "");
  const parts = [];
  let end = 0;
  for (const match of text.matchAll(/<(document|table|search|websearch) (?:title|words)="([^"\n]*)">\n?([\s\S]*?)(\n?<\/\1>|$)/g)) {
    const before = text.slice(end, match.index);
    if (before.trim()) parts.push({ type: "text" as const, text: before });
    const [all, kind, title, content, close] = match as unknown as [string, CreatedFile["kind"] | "search" | "websearch", string, string, string];
    if (kind === "document" || kind === "table") {
      parts.push({ type: "data" as const, name: "file", data: { kind, title, content, isDone: close !== "" } satisfies CreatedFile });
    } else if (close && kind === "search") {
      parts.push({ type: "data" as const, name: "search", data: { words: title, files: parseFound(content) } satisfies Search });
    } else if (close) {
      parts.push({ type: "data" as const, name: "web", data: { words: title, pages: parseFound(content) } satisfies WebSearch });
    }
    end = match.index + all.length;
  }
  const rest = text.slice(end);
  if (rest.trim()) parts.push({ type: "text" as const, text: rest });
  return parts;
}

function parseFound(json: string) {
  try {
    return JSON.parse(json);
  } catch {
    // Only a model that imitates our tags writes something like this.
    return [];
  }
}

/** Everything the searches of an answer have found. */
export const foundIn = (message: Pick<ThreadMessage, "content">) =>
  message.content.flatMap((part) => (part.type === "data" && part.name === "search" ? (part.data as Search).files : []));

/** The counterpart of splitAnswer: the text of a message with created files, for storage and for the model. */
export function textOf(message: Pick<ThreadMessage, "content"> | undefined) {
  const parts = (message?.content ?? []).map((part) => {
    if (part.type === "text") return part.text;
    if (part.type !== "data") return "";
    if (part.name === "search") return toNote("search", part.data.words, part.data.files);
    if (part.name === "web") return toNote("websearch", part.data.words, part.data.pages);
    if (part.name !== "file") return "";
    const { kind, title, content, isDone }: CreatedFile = part.data;
    return `\n\n<${kind} title="${title}">\n${content}${isDone ? `\n</${kind}>\n\n` : ""}`;
  });
  return parts.join("").trim();
}

function toNote(tag: string, words: string, found: object[]) {
  const json = JSON.stringify(found).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e");
  return `\n\n<${tag} words="${words}">${json}</${tag}>\n\n`;
}

/** The model does not need to read earlier searches. If it needs something again, it searches again and the numbers start over. */
export function textForModel(message: Pick<ThreadMessage, "content" | "role">) {
  const isSearch = (part: ThreadMessage["content"][number]) => part.type === "data" && ["search", "web"].includes(part.name);
  const text = textOf({ content: message.content.filter((part) => !isSearch(part)) as ThreadMessage["content"] });
  return message.role === "assistant" ? text.replace(new RegExp(WEB_SOURCE, "g"), "") : text;
}

/** [Web 1], and if the model combines several, also [Web 1, Web 3]. */
export const WEB_SOURCE = / ?\[Web \d+(?:, ?(?:Web )?\d+)*\]/;

/** A piece of a message in the form models expect. */
export type Part = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };

/** What the model gets to read: first the files, then the question. load fetches the original of a file. */
export async function toParts(message: Pick<ThreadMessage, "content" | "attachments" | "role">, load: (file: Attachment) => Promise<Blob | undefined>) {
  const parts: Part[] = [];
  for (const attachment of message.attachments ?? []) {
    const file = toFile(attachment);
    let rest = `<file name="${file.name}">\n${withSources(file)}\n</file>\n\n`;
    const images = file.images.length === 0 ? [] : await imagesOf(file.id, file.images, () => load(attachment)).catch((error) => {
      console.error(error);
      throw new Error(`${file.name} can no longer be read. Please upload the file again.`);
    });
    // Every image comes right after its source.
    images.forEach((url, i) => {
      const place = file.images[i];
      const source = `[${file.name}${place && `, ${place}`}]`;
      const end = rest.indexOf(source) + source.length;
      parts.push({ type: "text", text: rest.slice(0, end) }, { type: "image_url", image_url: { url } });
      rest = rest.slice(end);
    });
    parts.push({ type: "text", text: rest });
  }
  const text = textForModel(message);
  if (text) parts.push({ type: "text", text });
  return parts;
}

/** Stands alone on a line in the text and names the place that follows. */
export const PLACE = /^\[((?:Page|Slide) \d+|Sheet .+)\]$/m;

/** Turns [Page 2] into [quote.pdf, Page 2]. That way the model only has to copy a source. */
function withSources({ name, text }: StoredFile) {
  if (!PLACE.test(text)) return `[${name}]\n\n${text}`;
  return text.replace(new RegExp(PLACE, "gm"), `[${name.replaceAll("$", "$$$$")}, $1]`);
}

/** Follows the last question. Measured: without this reminder, a small model names only every third source. */
export function sourceReminder(messages: readonly Pick<ThreadMessage, "attachments">[]) {
  // With a photo, a source after every sentence would only be a distraction.
  const file = messages.flatMap((m) => m.attachments ?? []).map(toFile).findLast((f) => f.text);
  const example = file && withSources(file).match(/^\[.+\]$/m)?.[0];
  return example ? `\n\n(Put the source after every statement from the files, for example ${example}. Files you create contain no sources.)` : "";
}

/** Measured with Ministral 3: about 1050 tokens for a full-size image. */
const TOKENS_PER_IMAGE = 1100;

export function countFiles(attachments: readonly Attachment[] = []) {
  return attachments.map(toFile).reduce((sum, f) => sum + countTokens(f.text) + f.images.length * TOKENS_PER_IMAGE, 0);
}

/** Estimates the length in tokens. Digits and symbols count one by one, otherwise tables would be far underestimated. */
export function countTokens(text: string) {
  let tokens = 0;
  for (const [run] of text.matchAll(/\p{L}+|[^\p{L}\s]/gu)) tokens += Math.ceil(run.length / 5);
  return tokens;
}
