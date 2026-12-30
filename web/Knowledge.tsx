import { useAui, useAuiState } from "@assistant-ui/react";
import { Globe, Lightbulb, Search as SearchIcon } from "lucide-react";
import { useContext, useEffect, useState } from "react";
import { toPart, type ToolPart } from "./answer.ts";
import { FileView, PreviewContext } from "./Files.tsx";
import type { StoredFile } from "./files.ts";

/** A step on the way to the answer. It says what was searched for, opened it shows what was found. */
export function ToolStep({ data: step }: { data: ToolPart }) {
  const { setOpen } = useContext(PreviewContext);
  const isRunning = useAuiState((s) => s.message.status?.type === "running") && step.state === "running";
  const isWeb = step.name === "search_web";
  const count = isWeb ? step.pages.length : step.files.length;
  const place = isWeb ? "the web" : "company knowledge";
  const title = (
    <>
      {isWeb ? <Globe /> : <SearchIcon />}
      <span>
        {isRunning ? "Searching" : step.state === "done" ? "Searched" : "Could not search"} {place}
        {step.words && `: ${step.words}`}
        {step.state === "done" && (count === 0 ? " (nothing found)" : ` (${count} ${isWeb ? "page" : "file"}${count === 1 ? "" : "s"})`)}
      </span>
    </>
  );
  if (count === 0) return <p className="step" data-state={isRunning ? "running" : "done"}>{title}</p>;
  return (
    <details className="step">
      <summary>{title}</summary>
      <ul>
        {isWeb
          ? step.pages.map((page, i) => <li key={i}>{isWebAddress(page.url) ? <a href={page.url} target="_blank" rel="noreferrer">{page.title}</a> : page.title}</li>)
          : step.files.map((file) => (
              <li key={file.id}>
                <button onClick={() => setOpen({ id: previewId(file.id), place: file.places[0] || undefined })}>{file.name}</button>
                {file.places.some(Boolean) && <small> {file.places.join(", ")}</small>}
              </li>
            ))}
      </ul>
    </details>
  );
}

const isWebAddress = (url: string) => /^https?:\/\//.test(url) && URL.canParse(url);

/** What the model thought before it answered. Closed, because most people only want the answer. */
export function Thinking({ text }: { text: string }) {
  // As soon as something follows, the thinking is over.
  const isRunning = useAuiState((s) => {
    const last = s.message.parts.at(-1);
    return s.message.status?.type === "running" && last?.type === "reasoning" && last.text === text;
  });
  return (
    <details className="step" data-state={isRunning ? "running" : "done"}>
      <summary><Lightbulb /><span>{isRunning ? "Thinking…" : "Thoughts"}</span></summary>
      <div className="text">{text.trim()}</div>
    </details>
  );
}

/** Link to a page from this answer's search. */
export function WebLink({ number }: { number: number }) {
  const page = useAuiState((s) => {
    const search = s.message.parts.flatMap(toPart).find((part) => part.type === "tool" && part.name === "search_web");
    return search?.type === "tool" && search.name === "search_web" ? search.pages[number - 1] : undefined;
  });
  if (!page || !isWebAddress(page.url)) return <span className="unfounded" title="This page was not among the results.">Source not found</span>;
  return (
    <a className="source" href={page.url} title={page.title} target="_blank" rel="noreferrer">
      {new URL(page.url).hostname.replace(/^www\./, "")}
    </a>
  );
}

/** Switches on web search for this chat. It is always off at the beginning. */
export function WebSwitch() {
  const aui = useAui();
  const isOn = useIsWebOn();
  return (
    <button
      type="button"
      className="attach"
      aria-pressed={isOn}
      aria-label="Search the web"
      title={isOn ? "Switch off web search" : "Search the web"}
      onClick={() => aui.composer().setRunConfig({ custom: { web: !isOn } })}
    >
      <Globe />
    </button>
  );
}

export const useIsWebOn = () => useAuiState((s) => Boolean(s.composer.runConfig.custom?.web));

/** Tells files from company knowledge apart from those in the chat. */
const PREFIX = "wissen:";
export const previewId = (id: string) => PREFIX + id;

/** Shows the preview of a file from company knowledge while it is open. */
export function KnowledgeFile({ open }: { open: string | undefined }) {
  const id = open?.startsWith(PREFIX) ? open.slice(PREFIX.length) : undefined;
  const [file, setFile] = useState<StoredFile>();

  useEffect(() => {
    setFile(undefined);
    if (!id) return;
    let isClosed = false;
    const missing = { id, name: "No longer available", info: "", images: [], text: "This file is no longer in company knowledge or not available right now." };
    fetch(`/api/knowledge/${encodeURIComponent(id)}`)
      .then((response) => (response.ok ? response.json() : missing))
      .catch(() => missing)
      .then((file) => !isClosed && setFile(file));
    return () => {
      isClosed = true;
    };
  }, [id]);

  if (!file || file.id !== id) return null;
  const load = async () => {
    const response = await fetch(`/api/knowledge/${encodeURIComponent(id!)}/original`);
    return response.ok ? response.blob() : undefined;
  };
  return <FileView key={id} id={previewId(id)} file={file} load={load} />;
}
