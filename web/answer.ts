import type { ThreadAssistantMessagePart, ThreadMessage } from "@assistant-ui/react";
import type { AnswerEvent, AnswerPart, FilePart, ToolPart, Usage } from "../server/answer.ts";

export type { FilePart, ToolPart };

/** An answer as it is stored. model is its name at the time, because the connection may be gone later. */
export type Answer = { parts: AnswerPart[]; model?: string; usage?: Usage };

/** The answer after one more event. Parts that stay the same are not copied, so that React does not redraw them. */
export function addEvent(answer: Answer, event: AnswerEvent): Answer {
  if (event.type === "model") return { ...answer, model: event.name };
  if (event.type === "usage") return { ...answer, usage: event.usage };
  if (event.type === "error" || event.type === "done") return answer;

  const parts = [...answer.parts];
  const last = parts.at(-1);
  if (event.type === "text" || event.type === "thinking") {
    if (last?.type === event.type) parts[parts.length - 1] = { type: event.type, text: last.text + event.text };
    else parts.push(event);
    return { ...answer, parts };
  }
  const at = parts.findIndex((part) => "id" in part && part.type === event.type && part.id === event.id);
  let next: AnswerPart;
  if (event.type === "file") {
    const { add, ...file } = event;
    next = { ...file, content: (at < 0 ? "" : (parts[at] as FilePart).content) + add };
  } else next = event;
  parts.splice(at < 0 ? parts.length : at, 1, next);
  return { ...answer, parts };
}

/** What people read along. Thinking is folded away, so it must not hold up the answer behind it. */
const lengthOf = (event: AnswerEvent) => (event.type === "text" ? event.text.length : event.type === "file" ? event.add.length : 0);

/** Appends a new event to those still waiting to be shown. Small pieces of the same text become one. */
export function enqueue(waiting: AnswerEvent[], event: AnswerEvent) {
  const last = waiting.at(-1);
  if ((event.type === "text" || event.type === "thinking") && last?.type === event.type) waiting[waiting.length - 1] = { ...event, text: last.text + event.text };
  else if (event.type === "file" && last?.type === "file" && last.id === event.id) waiting[waiting.length - 1] = { ...event, add: last.add + event.add };
  else waiting.push(event);
}

export const waitingLength = (waiting: AnswerEvent[]) => waiting.reduce((sum, event) => sum + lengthOf(event), 0);

/** Takes about this many characters from the waiting events, only whole words. isOpen means: more may follow. */
export function take(waiting: AnswerEvent[], characters: number, isOpen: boolean) {
  const taken: AnswerEvent[] = [];
  while (waiting.length > 0) {
    const event = waiting[0]!;
    const length = lengthOf(event);
    if (length > 0 && characters <= 0) break;
    if (length > 0 && (event.type === "text" || event.type === "file")) {
      const text = event.type === "file" ? event.add : event.text;
      const mayGrow = isOpen && waiting.length === 1 && !(event.type === "file" && event.isDone);
      const end = length > characters || mayGrow ? (lastSpace(text, Math.min(length, Math.ceil(characters))) ?? (mayGrow ? 0 : length)) : length;
      if (end === 0) break;
      characters -= end;
      if (end < length) {
        const [now, later] = [text.slice(0, end), text.slice(end)];
        taken.push(event.type === "file" ? { ...event, add: now, isDone: false } : { ...event, text: now });
        waiting[0] = event.type === "file" ? { ...event, add: later } : { ...event, text: later };
        break;
      }
    }
    taken.push(event);
    waiting.shift();
  }
  return taken;
}

/** End of the last whole word. If not even the first one fits, such as a long link, then the end of that one. */
function lastSpace(text: string, to: number) {
  for (let i = to; i > 0; i--) if (/\s/.test(text[i - 1]!)) return i;
  const next = text.slice(to).search(/\s/);
  return next < 0 ? undefined : to + next + 1;
}

/** The parts in the form assistant-ui displays them. */
export const toContent = (parts: AnswerPart[]) =>
  parts.flatMap((part): ThreadAssistantMessagePart[] => {
    if (part.type === "file" || part.type === "tool") return [{ type: "data", name: part.type, data: part }];
    // Models like to send blank lines before a tool call.
    if (!part.text.trim()) return [];
    return [{ type: part.type === "thinking" ? "reasoning" : "text", text: part.text }];
  });

/** The counterpart of toContent. */
export const partsOf = (message: Pick<ThreadMessage, "content">) => message.content.flatMap(toPart);

export function toPart(part: { type: string; text?: string; name?: string; data?: unknown }): AnswerPart[] {
  if (part.type === "text") return [{ type: "text", text: part.text ?? "" }];
  if (part.type === "reasoning") return [{ type: "thinking", text: part.text ?? "" }];
  return part.type === "data" && (part.name === "file" || part.name === "tool") ? [part.data as FilePart | ToolPart] : [];
}

/** For storage. A step that was still running when the answer ended never finished. */
export function toAnswer(message: ThreadMessage): Answer {
  const parts = partsOf(message).map((part) => (part.type === "tool" && part.state === "running" ? { ...part, state: "failed" as const } : part));
  return { parts, ...(message.metadata.custom as Omit<Answer, "parts">) };
}
