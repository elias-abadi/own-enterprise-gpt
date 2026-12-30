import {
  ExportedMessageRepository,
  type RemoteThreadListAdapter,
  type ThreadHistoryAdapter,
  type ThreadMessage,
} from "@assistant-ui/react";
import { createAssistantStream } from "assistant-stream";
import { type Answer, toAnswer, toContent } from "./answer.ts";
import { type StoredFile, textForModel, textOf, toAttachment, toFile } from "./files.ts";
import { readOldAnswer } from "./oldAnswers.ts";

/** What a chat belongs to. */
type Home = { project: string | null; assistant: string | null };
type StoredChat = { id: string; title: string; updated: number } & Home;
type StoredMessage = {
  id: string;
  parent: string | null;
  role: "user" | "assistant";
  /** For an answer, only the search still reads this. */
  text: string;
  /** Missing for questions and for answers from earlier versions. */
  answer?: Answer | null;
  state: "complete" | "stopped" | "error";
  files: StoredFile[];
};

/** Tells the interface when saving or loading fails, and with undefined when it works again. */
export type OnProblem = (problem: string | undefined) => void;

const GONE = "This chat no longer exists.";

/** Fetches the original of an uploaded file. undefined if it does not exist. */
export async function loadOriginal(chatId: string, fileId: string) {
  const response = await fetch(`/api/chats/${chatId}/files/${fileId}`);
  return response.ok ? response.blob() : undefined;
}

async function request(onProblem: OnProblem, method: string, path: string, body?: object) {
  const response = await fetch("/api/chats" + path, {
    method,
    headers: { "Content-Type": body instanceof Blob ? "application/octet-stream" : "application/json" },
    body: body instanceof Blob ? body : body && JSON.stringify(body),
  }).catch(() => undefined);
  if (response?.ok) {
    onProblem(undefined);
    return response;
  }
  const problem =
    response?.status === 404
      ? GONE
      : "The server is not available right now. Changes are not being saved.";
  onProblem(problem);
  throw new Error(problem);
}

const toListItem = (chat: StoredChat) => {
  homes.set(chat.id, chat);
  return {
    status: "regular" as const,
    remoteId: chat.id,
    title: chat.title || undefined,
    lastMessageAt: new Date(chat.updated),
  };
};

/** What every known chat belongs to. */
const homes = new Map<string, Home>();

/** null means: in no project. undefined means: the chat is not saved or not loaded yet. */
export const projectOf = (chatId: string | undefined) => (chatId ? homes.get(chatId)?.project : undefined);
export const assistantOf = (chatId: string | undefined) => (chatId ? homes.get(chatId)?.assistant : undefined);

/** Stops all chats of a project before it is deleted. Returns a way to undo that. */
export function forgetProject(project: string) {
  const chats = [...homes].filter(([, home]) => home.project === project).map(([id]) => id);
  for (const id of chats) {
    deleted.add(id);
    stoppers.get(id)?.();
  }
  return () => chats.forEach((id) => deleted.delete(id));
}

/** Deleted chats. An answer that was still running must not save anything afterwards. */
const deleted = new Set<string>();

/** How to stop the answer of a chat, per chat. */
const stoppers = new Map<string, () => void>();

/** The list of chats: load, create, name, delete. */
export function createChatList(onProblem: OnProblem, onMissing: () => void, newHome: () => Partial<Home>): RemoteThreadListAdapter {
  const send = request.bind(null, onProblem);
  return {
    async list() {
      const chats: StoredChat[] = await (await send("GET", "")).json();
      return { threads: chats.map(toListItem) };
    },
    async fetch(id) {
      const response = await send("GET", `/${id}`).catch((error) => {
        onMissing();
        throw error;
      });
      return toListItem(await response.json());
    },
    async initialize() {
      const { project = null, assistant = null } = newHome();
      const { id } = await (await send("POST", "", { project, assistant })).json();
      homes.set(id, { project, assistant });
      return { remoteId: id };
    },
    async rename(id, title) {
      await send("PATCH", `/${id}`, { title });
    },
    async delete(id) {
      deleted.add(id);
      stoppers.get(id)?.();
      await send("DELETE", `/${id}`).catch((error) => {
        deleted.delete(id);
        throw error;
      });
    },
    async generateTitle(id, messages) {
      const question = messages.find((m) => m.role === "user");
      const title = shorten(textOf(question) || question?.attachments?.[0]?.name || "");
      await send("PATCH", `/${id}`, { title });
      return createAssistantStream((stream) => {
        stream.appendText(title);
        stream.close();
      });
    },
    archive: () => Promise.reject(new Error("Archiving is not supported.")),
  };
}

export type Found = { id: string; title: string; excerpt: string };

/** The search term is not in the address, so that it does not end up in logs. */
export async function searchChats(query: string, signal: AbortSignal): Promise<Found[]> {
  const response = await fetch("/api/chats/search", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query }),
    signal,
  });
  if (!response.ok) throw new Error(await response.text());
  return response.json();
}

type OpenChat = {
  /** Missing as long as the chat is still empty and not saved. */
  currentId: () => string | undefined;
  /** Creates the chat when something is saved for the first time. */
  getId: () => Promise<string>;
  stop: () => void;
  reloadList: () => void;
};

/** The history of a single chat. */
export function createHistory(onProblem: OnProblem, chat: OpenChat): ThreadHistoryAdapter {
  const send = request.bind(null, onProblem);
  return {
    async load() {
      const id = chat.currentId();
      if (!id) return { messages: [] };
      // Until the history has arrived, a new question waits too. Otherwise it would appear in a seemingly empty chat.
      let response: Response | undefined;
      while (!response) {
        response = await send("GET", `/${id}/messages`).catch(async (error) => {
          if (error.message === GONE) throw error;
          await new Promise((resolve) => setTimeout(resolve, 2000));
          return undefined;
        });
      }
      const stored: StoredMessage[] = await response.json();
      const last = stored.at(-1);
      // If the page was closed during an answer, the last question stands there alone.
      if (last?.role === "user") {
        stored.push({ id: UNANSWERED + last.id, parent: last.id, role: "assistant", text: "", state: "error", files: [] });
      }
      return ExportedMessageRepository.fromBranchableArray(
        stored.map((m) => ({ parentId: m.parent, message: toMessage(m) })),
        { headId: stored.at(-1)?.id ?? null },
      );
    },
    async append({ parentId, message }) {
      if (message.role === "system") return;
      const isFollowUp = parentId !== null;
      const id = await chat.getId();
      if (deleted.has(id)) return;
      stoppers.set(id, chat.stop);
      await send("POST", `/${id}/messages`, {
        id: message.id,
        parent: parentId?.replace(UNANSWERED, "") ?? null,
        role: message.role,
        text: message.role === "user" ? textOf(message) : textForModel(message),
        answer: message.role === "assistant" ? toAnswer(message) : null,
        state: stateOf(message),
        files: message.attachments?.map(toFile) ?? [],
      } satisfies StoredMessage);
      // After reloading, the browser no longer has the originals, but by then they are on the server.
      for (const { id: fileId, file } of message.attachments ?? []) {
        if (file) await send("PUT", `/${id}/files/${fileId}`, file);
      }
      // Continuing an old chat moves it to the top of the list.
      if (isFollowUp && message.role === "user") chat.reloadList();
    },
  };
}

/** Marks the placeholder for a missing answer. It is never saved. */
const UNANSWERED = "unbeantwortet-";

function toMessage({ id, role, text, state, files, answer }: StoredMessage) {
  if (role === "user") return { id, role, content: text, attachments: files.map(toAttachment) };
  const status =
    state === "complete"
      ? ({ type: "complete", reason: "stop" } as const)
      : state === "stopped"
        ? ({ type: "incomplete", reason: "cancelled" } as const)
        : ({
            type: "incomplete",
            reason: "error",
            error: text || answer?.parts.length ? "The answer was interrupted and is incomplete." : "This question was not answered.",
          } as const);
  const { parts, ...custom } = answer ?? { parts: readOldAnswer(text) };
  return { id, role, content: toContent(parts), status, metadata: { custom } };
}

function stateOf({ status }: ThreadMessage): StoredMessage["state"] {
  if (status?.type !== "incomplete") return "complete";
  return status.reason === "cancelled" ? "stopped" : "error";
}

/** The beginning of the first question, at most 60 characters and without half a word at the end. */
function shorten(text: string) {
  const line = text.replace(/\s+/g, " ").trim();
  if (line.length <= 60) return line || "New chat";
  return line.slice(0, 60).replace(/\s\S*$/, "") + "…";
}
