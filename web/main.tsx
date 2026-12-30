import "@fontsource-variable/instrument-sans";
import {
  AssistantRuntimeProvider,
  type AssistantRuntime,
  useAui,
  useAuiState,
  useLocalRuntime,
  useRemoteThreadListRuntime,
} from "@assistant-ui/react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { AssistantProvider } from "./Assistants.tsx";
import { createModel } from "./askModel.ts";
import { Chat } from "./Chat.tsx";
import { createChatList, createHistory, loadOriginal, assistantOf, projectOf } from "./chatStore.ts";
import { fileReader } from "./files.ts";
import type { Model } from "./models.ts";
import { ProjectProvider } from "./Projects.tsx";
import "./style.css";

function App() {
  const selectedModel = useRef<Pick<Model, "ref" | "images">>({ ref: "" });
  const [problem, setProblem] = useState<string>();
  const [address, open] = useAddress();
  const chatList = useMemo(() => createChatList(setProblem, () => open({}), readAddress), []);

  const runtime = useRemoteThreadListRuntime({
    adapter: chatList,
    threadId: address.chat,
    // Without an id it is a new chat. On a project's page it belongs to that project.
    onThreadIdChange: (chat) => (chat ? open({ chat }) : readAddress().chat && open({})),
    // Runs once per open chat. That way an answer can continue while you read another one.
    runtimeHook: function useOneChat() {
      const aui = useAui();
      const open = useRef<AssistantRuntime>(undefined);
      const history = useMemo(
        () =>
          createHistory(setProblem, {
            currentId: () => aui.threadListItem().getState().remoteId,
            getId: async () => (await aui.threadListItem().initialize()).remoteId,
            stop: () => open.current?.thread.cancelRun(),
            reloadList: () => aui.threads().reload(),
          }),
        [aui],
      );
      const model = useMemo(
        () =>
          createModel({
            model: () => selectedModel.current,
            async load({ id, file }) {
              const chat = aui.threadListItem().getState().remoteId;
              // The browser still has files that were just uploaded, older ones come from the server.
              return file ?? (chat ? loadOriginal(chat, id) : undefined);
            },
            async home() {
              // A first question waits here until the chat has been created. Only then is it clear where it belongs.
              const { remoteId } = await aui.threadListItem().initialize();
              return { project: projectOf(remoteId) ?? undefined, assistant: assistantOf(remoteId) ?? undefined };
            },
          }),
        [aui],
      );
      return (open.current = useLocalRuntime(model, { adapters: { history, attachments: fileReader } }));
    },
  });

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <Home address={address} open={open}>
        <Chat problem={problem} onModel={(model) => { selectedModel.current = model; }} />
      </Home>
    </AssistantRuntimeProvider>
  );
}

/** A chat knows its project and its assistant itself, for a new one the address counts. */
function Home({ address, open, children }: { address: Address; open: (next: Address) => void; children: ReactNode }) {
  const project = useAuiState((s) => projectOf(s.threadListItem.remoteId));
  const assistant = useAuiState((s) => assistantOf(s.threadListItem.remoteId));
  const home = address.chat ? { project, assistant } : address;
  return (
    <ProjectProvider id={home.project ?? undefined} open={(project) => open({ project })}>
      <AssistantProvider id={home.assistant ?? undefined} open={(assistant) => open({ assistant })}>
        {children}
      </AssistantProvider>
    </ProjectProvider>
  );
}

/** What is open: a chat, a project's page, a new chat with an assistant or an ordinary new chat. */
type Address = { chat?: string; project?: string; assistant?: string };

/** Stands after the # in the address. This makes reload and back work as expected. */
function readAddress(): Address {
  const [, kind, id] = location.hash.match(/^#(project\/|assistant\/)?(.+)$/) ?? [];
  if (!id) return {};
  return kind === "project/" ? { project: id } : kind === "assistant/" ? { assistant: decodeURIComponent(id) } : { chat: id };
}

function useAddress() {
  const [address, setAddress] = useState(readAddress);
  useEffect(() => {
    const update = () => setAddress(readAddress());
    addEventListener("popstate", update);
    return () => removeEventListener("popstate", update);
  }, []);
  const change = (next: Address) => {
    const { chat, project, assistant } = next;
    const hash = chat ? `#${chat}` : project ? `#project/${project}` : assistant ? `#assistant/${encodeURIComponent(assistant)}` : "";
    if (hash !== location.hash) history.pushState(null, "", hash || location.pathname);
    setAddress(next);
  };
  return [address, change] as const;
}

const root = document.getElementById("root")!;
createRoot(root, {
  // Without this note, an unexpected error would leave nothing but a white page.
  onUncaughtError(error) {
    console.error(error);
    root.innerHTML = `<p class="crash">Something went wrong. Your chats are saved. <a href="">Reload</a></p>`;
  },
}).render(<App />);
