import { ThreadListPrimitive, useAui, useAuiState } from "@assistant-ui/react";
import { useEffect, useState } from "react";
import { type Found, projectOf, searchChats } from "./chatStore.ts";
import { dayGroup } from "./dates.ts";
import { ProjectList } from "./Projects.tsx";
import { Row } from "./Row.tsx";

export function ChatList({ onOpen }: { onOpen: () => void }) {
  const [query, setQuery] = useState("");
  return (
    <nav className="chats" aria-label="Projects and chats">
      <input
        type="search"
        className="search"
        aria-label="Search chats"
        placeholder="Search"
        maxLength={200}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      {query.trim() ? <Results query={query.trim()} onOpen={onOpen} /> : <Everything onOpen={onOpen} />}
    </nav>
  );
}

function Results({ query, onOpen }: { query: string; onOpen: () => void }) {
  const aui = useAui();
  const openId = useAuiState((s) => s.threadListItem.remoteId);
  const [found, setFound] = useState<Found[] | "failed">();

  useEffect(() => {
    const control = new AbortController();
    // Only search once the typing pauses.
    const timer = setTimeout(() => {
      searchChats(query, control.signal).then(setFound, () => control.signal.aborted || setFound("failed"));
    }, 200);
    return () => {
      clearTimeout(timer);
      control.abort();
    };
  }, [query]);

  if (found === "failed") return <p role="alert">Search is not working right now.</p>;
  if (found?.length === 0) return <p role="status">Nothing found.</p>;
  return found?.map(({ id, title, excerpt }) => (
    <button
      key={id}
      className="found"
      data-active={id === openId || undefined}
      onClick={() => {
        aui.threads().switchToThread(id);
        onOpen();
      }}
    >
      <span>{title || "New chat"}</span>
      {excerpt && <small>{excerpt}</small>}
    </button>
  ));
}

function Everything({ onOpen }: { onOpen: () => void }) {
  const aui = useAui();
  const isLoading = useAuiState((s) => s.threads.isLoading);
  const hasFailed = useAuiState((s) => s.threads.loadError !== undefined);
  const isEmpty = useAuiState((s) => s.threads.threadIds.length === 0);

  return (
    <>
      <ProjectList onOpen={onOpen} />
      {hasFailed ? (
        <p>
          The chats could not be loaded.{" "}
          <button className="link" onClick={() => aui.threads().reload()}>
            Load again
          </button>
        </p>
      ) : (
        isEmpty &&
        !isLoading && (
          <>
            <h2>Chats</h2>
            <p>Your chats will appear here.</p>
          </>
        )
      )}
      <Chats project={null} onOpen={onOpen} />
    </>
  );
}

/** The chats of a project, or with null all chats without one. */
export function Chats({ project, onOpen }: { project: string | null; onOpen?: () => void }) {
  return <ThreadListPrimitive.Items>{() => <Item project={project} onOpen={onOpen} />}</ThreadListPrimitive.Items>;
}

function Item({ project, onOpen }: { project: string | null; onOpen?: () => void }) {
  const aui = useAui();
  const title = useAuiState((s) => s.threadListItem.title) || "New chat";
  const isActive = useAuiState((s) => s.threads.mainThreadId === s.threadListItem.id);
  const isHere = useAuiState((s) => projectOf(s.threadListItem.remoteId) === project);
  // Only the first row of each group carries the heading.
  const heading = useAuiState((s) => {
    if (project !== null) return;
    const chats = s.threads.threadItems.filter((item) => item.status === "regular" && projectOf(item.remoteId) === null);
    const index = chats.findIndex((item) => item.id === s.threadListItem.id);
    const group = dayGroup(chats[index]?.lastMessageAt);
    return index === 0 || (index > 0 && dayGroup(chats[index - 1]!.lastMessageAt) !== group) ? group : undefined;
  });
  if (!isHere) return null;
  const row = (
    <Row
      title={title}
      isActive={isActive}
      question="For good?"
      onOpen={() => {
        aui.threadListItem().switchTo();
        onOpen?.();
      }}
      onRename={(next) => aui.threadListItem().rename(next)}
      onDelete={() => aui.threadListItem().delete()}
    />
  );
  return (
    <>
      {heading && <h2>{heading}</h2>}
      {row}
    </>
  );
}
