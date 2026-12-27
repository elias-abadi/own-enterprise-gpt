import {
  ActionBarPrimitive,
  AuiIf,
  BranchPickerPrimitive,
  ComposerPrimitive,
  ErrorPrimitive,
  MessagePrimitive,
  ThreadListPrimitive,
  ThreadPrimitive,
  useAuiState,
} from "@assistant-ui/react";
import { ArrowDown, ArrowUp, Check, ChevronLeft, ChevronRight, Copy, PanelLeft, Paperclip, Pencil, Plus, RotateCcw, Square } from "lucide-react";
import { type ComponentProps, useContext, useEffect, useMemo, useState } from "react";
import { AssistantCards, AssistantTitle, useAssistants } from "./Assistants.tsx";
import { ChatList } from "./ChatList.tsx";
import { CreatedFileCard, FileCard, PreviewContext } from "./Files.tsx";
import { countFiles, countTokens, textForModel, toAttachment } from "./files.ts";
import { KnowledgeFile, SearchNote, useIsWebOn, WebNote, WebSwitch } from "./Knowledge.tsx";
import { Markdown } from "./Markdown.tsx";
import { ProjectFile, ProjectPage, ProjectTitle } from "./Projects.tsx";
import { ProjectContext } from "./projectStore.ts";

type Info = { company: string; modelNote: string; modelContext: number; web: boolean };

const isNarrow = () => matchMedia("(max-width: 800px)").matches;

export function Chat({ problem }: { problem: string | undefined }) {
  const [info, setInfo] = useState<Info>({ company: "", modelNote: "", modelContext: Infinity, web: false });
  const isWebOn = useIsWebOn();
  const { current: assistant } = useAssistants();
  const [isListOpen, setIsListOpen] = useState(!isNarrow());
  const isEmpty = useAuiState((s) => s.thread.messages.length === 0 && !s.thread.isLoading);
  const { selected, current: project, open: openProject } = useContext(ProjectContext);

  useEffect(() => {
    // The chat still works without these details, so there is no error message here.
    fetch("/api/info").then((r) => r.json()).then(setInfo).catch(() => {});
  }, []);

  // On narrow screens the list covers the chat and closes after a choice.
  const closeIfNarrow = () => isNarrow() && setIsListOpen(false);

  const [open, setOpen] = useState<ComponentProps<typeof PreviewContext>["value"]["open"]>();
  const [panel, setPanel] = useState<HTMLElement | null>(null);
  const preview = useMemo(() => ({ open, setOpen, panel }), [open, panel]);

  useEffect(() => {
    const closeOnEscape = (e: KeyboardEvent) => e.key === "Escape" && !e.defaultPrevented && setOpen(undefined);
    addEventListener("keydown", closeOnEscape);
    return () => removeEventListener("keydown", closeOnEscape);
  }, []);

  return (
    <PreviewContext value={preview}>
      <ComposerPrimitive.AttachmentDropzone className="app">
        <header>
          <button className="toggle" aria-label="Chats" title="Chats" aria-expanded={isListOpen} onClick={() => setIsListOpen(!isListOpen)}>
            <PanelLeft />
          </button>
          <strong>{info.company}</strong>
          <ProjectTitle />
          <AssistantTitle />
          <ThreadListPrimitive.New
            className="new-chat"
            onClick={() => {
              openProject(undefined);
              closeIfNarrow();
            }}
          >
            <Plus /> New chat
          </ThreadListPrimitive.New>
        </header>
        <main>
          {isListOpen && <ChatList onOpen={closeIfNarrow} />}
          <ThreadPrimitive.Root className="thread">
            <ThreadPrimitive.Viewport className="viewport" turnAnchor="top" scrollToBottomOnThreadSwitch={!isEmpty}>
              <div className={!isEmpty ? "column" : selected ? "column empty with-project" : "column empty"}>
                {isEmpty && <h1>{selected?.name ?? assistant?.name ?? "How can I help?"}</h1>}
                {isEmpty && assistant && <p className="description">{assistant.description}</p>}
                <ThreadPrimitive.Messages components={{ UserMessage, UserEditComposer: EditQuestion, AssistantMessage }} />
                <ThreadPrimitive.ViewportFooter className="footer">
                  <ThreadPrimitive.ScrollToBottom className="to-bottom" aria-label="To the end" title="To the end">
                    <ArrowDown />
                  </ThreadPrimitive.ScrollToBottom>
                  {problem && (
                    <p className="problem" role="alert">
                      {problem}
                    </p>
                  )}
                  <Composer modelContext={info.modelContext} hasWeb={info.web} hasProblem={problem !== undefined} />
                  <p className="note">
                    {isWebOn ? "Search terms from your questions go to the web. Files and company knowledge do not." : info.modelNote}
                  </p>
                </ThreadPrimitive.ViewportFooter>
                {isEmpty && !selected && !assistant && <AssistantCards />}
                {isEmpty && project && <ProjectPage project={project} />}
                {/* If a source opens a file from the project or company knowledge, its preview needs a card. */}
                <div hidden>
                  <KnowledgeFile open={open?.id} />
                  {!isEmpty && project?.files.filter((file) => file.id === open?.id).map((file) => <ProjectFile key={file.id} project={project.id} file={file} />)}
                </div>
              </div>
            </ThreadPrimitive.Viewport>
          </ThreadPrimitive.Root>
          <aside className="preview" aria-label="Preview" hidden={!open} ref={setPanel} />
        </main>
      </ComposerPrimitive.AttachmentDropzone>
    </PreviewContext>
  );
}

/** This many tokens stay free for the answer and the model's instructions. */
const RESERVED = 4000;

function Composer({ modelContext, hasWeb, hasProblem }: { modelContext: number; hasWeb: boolean; hasProblem: boolean }) {
  const isRunning = useAuiState((s) => s.thread.isRunning);
  const share = useLength() / (modelContext - RESERVED);
  // A file that is still being read or cannot be read must not go missing unnoticed.
  const isWaiting = useAuiState((s) => s.composer.attachments.some((a) => a.status.type !== "requires-action"));
  const hasBroken = useAuiState((s) => s.composer.attachments.some((a) => a.status.type === "incomplete"));
  // The question is saved first, then the model starts. No second one should slip in between.
  const isStarting = useAuiState((s) => !s.thread.isRunning && s.thread.messages.at(-1)?.role === "user") && !hasProblem;
  const isBlocked = isWaiting || isStarting || share > 1;
  return (
    <ComposerPrimitive.Root className="composer" onSubmit={(e) => isBlocked && e.preventDefault()}>
      <div className="files">
        <ComposerPrimitive.Attachments>{({ attachment }) => <FileCard file={attachment} />}</ComposerPrimitive.Attachments>
      </div>
      {hasBroken && (
        <p className="problem" role="alert">
          Remove the files marked in red, then you can send.
        </p>
      )}
      {share > 1 && (
        <p className="problem" role="alert">
          Too long for the model: only about {Math.floor(100 / share)} percent of it fits. Remove something or start a new chat.
        </p>
      )}
      <ComposerPrimitive.AddAttachment className="attach" aria-label="Attach file" title="Attach file">
        <Paperclip />
      </ComposerPrimitive.AddAttachment>
      {hasWeb && <WebSwitch />}
      <ComposerPrimitive.Input
        autoFocus
        rows={1}
        maxRows={10}
        aria-label="Question"
        placeholder="Ask a question"
        onKeyDown={(e) => {
          // You can already type while an answer is running. Enter should not add an empty line then.
          if (isRunning && e.key === "Enter" && !e.shiftKey) e.preventDefault();
        }}
      />
      {isRunning ? (
        <ComposerPrimitive.Cancel className="send" aria-label="Stop" title="Stop">
          <Square fill="currentColor" />
        </ComposerPrimitive.Cancel>
      ) : (
        <ComposerPrimitive.Send className="send" disabled={isBlocked} aria-label="Send" title="Send">
          <ArrowUp />
        </ComposerPrimitive.Send>
      )}
    </ComposerPrimitive.Root>
  );
}

/** Estimated length of everything the model would have to read for the next question. */
function useLength() {
  const messages = useAuiState((s) => s.thread.messages);
  const attachments = useAuiState((s) => s.composer.attachments);
  const text = useAuiState((s) => s.composer.text);
  // During an answer the history changes constantly, and sending is not possible anyway.
  const isRunning = useAuiState((s) => s.thread.isRunning);
  const before = useMemo(
    () => (isRunning ? 0 : messages.reduce((sum, m) => sum + countTokens(textForModel(m)) + countFiles(m.attachments), 0)),
    [isRunning, messages],
  );
  const files = useMemo(() => countFiles(attachments), [attachments]);
  const { current: project } = useContext(ProjectContext);
  const fromProject = useMemo(() => (project ? countTokens(project.instructions) + countFiles(project.files.map(toAttachment)) : 0), [project]);
  return before + files + fromProject + countTokens(text);
}

function UserMessage() {
  const [isOpen, setIsOpen] = useState(false);
  const text = useAuiState((s) => s.message.parts.map((p) => (p.type === "text" ? p.text : "")).join(""));
  const isLong = text.length > 300 || text.split("\n").length > 6;
  return (
    <MessagePrimitive.Root className="question">
      <div className="files">
        <MessagePrimitive.Attachments>{({ attachment }) => <FileCard file={attachment} />}</MessagePrimitive.Attachments>
      </div>
      {text && (
        <div className="bubble">
          <div className={isLong && !isOpen ? "text clamped" : "text"}>{text}</div>
          {isLong && (
            <button className="more" aria-expanded={isOpen} onClick={() => setIsOpen(!isOpen)}>
              {isOpen ? "Show less" : "Show more"}
            </button>
          )}
        </div>
      )}
      <ActionBarPrimitive.Root hideWhenRunning className="actions">
        <Versions />
        <ActionBarPrimitive.Edit aria-label="Edit question" title="Edit">
          <Pencil />
        </ActionBarPrimitive.Edit>
      </ActionBarPrimitive.Root>
    </MessagePrimitive.Root>
  );
}

/** An edited question does not replace the old one but is kept next to it as another version. */
function EditQuestion() {
  return (
    <MessagePrimitive.Root className="question editing">
      <ComposerPrimitive.Root className="composer">
        <div className="files">
          <ComposerPrimitive.Attachments>{({ attachment }) => <FileCard file={attachment} />}</ComposerPrimitive.Attachments>
        </div>
        <ComposerPrimitive.Input autoFocus rows={1} maxRows={15} aria-label="Edit question" />
        <div className="choice">
          <ComposerPrimitive.Cancel>Cancel</ComposerPrimitive.Cancel>
          <ComposerPrimitive.Send className="primary">Send</ComposerPrimitive.Send>
        </div>
      </ComposerPrimitive.Root>
    </MessagePrimitive.Root>
  );
}

/** Moves between the versions of a question or an answer. */
function Versions() {
  return (
    <BranchPickerPrimitive.Root hideWhenSingleBranch className="versions">
      <BranchPickerPrimitive.Previous aria-label="Previous version" title="Previous version">
        <ChevronLeft />
      </BranchPickerPrimitive.Previous>
      <BranchPickerPrimitive.Number />/<BranchPickerPrimitive.Count />
      <BranchPickerPrimitive.Next aria-label="Next version" title="Next version">
        <ChevronRight />
      </BranchPickerPrimitive.Next>
    </BranchPickerPrimitive.Root>
  );
}

// Kept outside, so that React does not rebuild the answer at every step.
const parts = { Text: Markdown, data: { by_name: { file: CreatedFileCard, search: SearchNote, web: WebNote } } };

function AssistantMessage() {
  return (
    <MessagePrimitive.Root className="answer">
      <MessagePrimitive.Parts components={parts} />
      <AuiIf condition={(s) => s.message.status?.type === "running" && s.message.parts.every((p) => p.type === "data" && p.name !== "file")}>
        <span className="waiting" role="status" aria-label="Answer is coming" />
      </AuiIf>
      <AuiIf condition={(s) => s.message.status?.type === "incomplete" && s.message.status.reason === "cancelled"}>
        <p className="stopped">Stopped</p>
      </AuiIf>
      <MessagePrimitive.Error>
        <ErrorPrimitive.Root className="error">
          <ErrorPrimitive.Message />
          <ActionBarPrimitive.Reload className="retry">
            <RotateCcw /> Try again
          </ActionBarPrimitive.Reload>
        </ErrorPrimitive.Root>
      </MessagePrimitive.Error>
      <ActionBarPrimitive.Root hideWhenRunning className="actions">
        <AuiIf condition={(s) => s.message.parts.some((p) => p.type === "text")}>
          <ActionBarPrimitive.Copy aria-label="Copy" title="Copy">
            <AuiIf condition={(s) => s.message.isCopied}>
              <Check />
            </AuiIf>
            <AuiIf condition={(s) => !s.message.isCopied}>
              <Copy />
            </AuiIf>
          </ActionBarPrimitive.Copy>
        </AuiIf>
        {/* If there was an error, "Try again" is already there. */}
        <AuiIf condition={(s) => s.message.status?.type !== "incomplete" || s.message.status.reason !== "error"}>
          <ActionBarPrimitive.Reload aria-label="Regenerate" title="Regenerate">
            <RotateCcw />
          </ActionBarPrimitive.Reload>
        </AuiIf>
        <Versions />
      </ActionBarPrimitive.Root>
    </MessagePrimitive.Root>
  );
}
