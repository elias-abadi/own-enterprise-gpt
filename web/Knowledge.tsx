import { useAui, useAuiState } from "@assistant-ui/react";
import { Globe, Search as SearchIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { FileView } from "./Files.tsx";
import type { Search, StoredFile, WebSearch } from "./files.ts";

/** Shown above the answer, so that it is clear where it comes from. */
export function SearchNote({ data: { words, files } }: { data: Search }) {
  return (
    <p className="searched">
      <SearchIcon />
      <span>
        Searched company knowledge{words && `: ${words}`}
        {files.length === 0 && " (nothing found)"}
      </span>
    </p>
  );
}

export function WebNote({ data: { words, pages } }: { data: WebSearch }) {
  return (
    <p className="searched">
      <Globe />
      <span>
        Searched the web: {words}
        {pages.length === 0 && " (nothing found)"}
      </span>
    </p>
  );
}

/** Link to a page from this answer's search. */
export function WebLink({ number }: { number: number }) {
  const page = useAuiState((s) => {
    const search = s.message.parts.find((p) => p.type === "data" && p.name === "web");
    return search?.type === "data" ? (search.data as WebSearch).pages[number - 1] : undefined;
  });
  if (!page || !/^https?:\/\//.test(page.url)) return <span className="unfounded" title="This page was not among the results.">Source not found</span>;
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
    fetch(`/api/knowledge/${id}`)
      .then((response) => (response.ok ? response.json() : missing))
      .catch(() => missing)
      .then((file) => !isClosed && setFile(file));
    return () => {
      isClosed = true;
    };
  }, [id]);

  if (!file || file.id !== id) return null;
  const load = async () => {
    const response = await fetch(`/api/knowledge/${id}/original`);
    return response.ok ? response.blob() : undefined;
  };
  return <FileView key={id} id={previewId(id)} file={file} load={load} />;
}
