import { AttachmentPrimitive, type Attachment, useAuiState } from "@assistant-ui/react";
import { Download, FileText, Image, Table2, X } from "lucide-react";
import { createContext, lazy, Suspense, type ReactNode, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { loadOriginal } from "./chatStore.ts";
import { formats, saveAs } from "./download.ts";
import type { FilePart } from "./answer.ts";
import { foundIn, isPicture, PLACE, type StoredFile, toFile } from "./files.ts";
import { previewId } from "./Knowledge.tsx";
import { DocumentText } from "./Markdown.tsx";
import { ProjectContext } from "./projectStore.ts";
import { parseTable, toCells } from "./table.ts";

// The viewers for PDF and Word are large and only loaded when first opened.
const Original = lazy(() => import("./Original.tsx").then((m) => ({ default: m.Original })));

/** place is a place as it appears in the text for the model: "Page 2", "Slide 3" or "Sheet Revenue". */
type Open = { id: string; place?: string };
type PreviewState = { open?: Open; setOpen: React.Dispatch<React.SetStateAction<Open | undefined>>; panel: HTMLElement | null };

/** Which file is open next to the chat, and where it is drawn. */
export const PreviewContext = createContext<PreviewState>({ setOpen: () => {}, panel: null });

/** A file that belongs to a message. */
export function FileCard({ file }: { file: Attachment }) {
  const { status } = file;
  const messageId = useAuiState((s) => (status.type === "complete" ? s.message.id : ""));
  const chatId = useAuiState((s) => s.threadListItem.remoteId);
  // The browser still has files that were just uploaded, older ones come from the server.
  const load = async () => file.file ?? (chatId ? loadOriginal(chatId, file.id) : undefined);
  const stored = toFile(file);
  const info = status.type === "running" ? "Reading …" : status.type === "incomplete" ? (status.message ?? "") : stored.info;
  return (
    <AttachmentPrimitive.Root className="file" data-state={status.type}>
      <FileView id={messageId + file.id} file={{ ...stored, info }} load={load} />
      {status.type !== "complete" && (
        <AttachmentPrimitive.Remove className="icon" aria-label={`Remove ${file.name}`} title="Remove">
          <X />
        </AttachmentPrimitive.Remove>
      )}
    </AttachmentPrimitive.Root>
  );
}

/** An uploaded file with preview. One that is still being read or cannot be read has none. */
export function FileView({ id, file, load }: { id: string; file: StoredFile; load: () => Promise<Blob | undefined> }) {
  const { name, info, text, images } = file;
  const isLoaded = text !== "" || images.length > 0;
  const showText = (place?: string, hint?: string) => <ReadText name={name} text={text} place={place} hint={hint} />;
  const isText = info === "Text" || /\.(txt|md|csv)$/i.test(name);
  return (
    <Card
      id={id}
      name={name}
      info={info}
      icon={isPicture(name) && isLoaded ? <Picture name={name} load={load} isSmall /> : <FileText />}
      actions={<DownloadOriginal name={name} load={load} />}
      preview={
        isLoaded &&
        ((target) =>
          isPicture(name) ? (
            <Picture name={name} load={load} />
          ) : isText ? (
            showText()
          ) : (
            <Suspense>
              <Original
                name={name}
                load={load}
                target={target}
                fallback={showText(target.place, "The original cannot be shown. This is the text the model has read.")}
              />
            </Suspense>
          ))
      }
    />
  );
}

/** An uploaded image, small on the card or large in the preview. */
function Picture({ name, load, isSmall }: { name: string; load: () => Promise<Blob | undefined>; isSmall?: boolean }) {
  const [url, setUrl] = useState<string>();
  const [hasFailed, setHasFailed] = useState(false);
  useEffect(() => {
    let isClosed = false;
    let url: string | undefined;
    load().then(
      (blob) => {
        if (isClosed) return;
        if (blob) setUrl((url = URL.createObjectURL(blob)));
        else setHasFailed(true);
      },
      () => !isClosed && setHasFailed(true),
    );
    return () => {
      isClosed = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, []);
  if (isSmall) return url && !hasFailed ? <img className="thumbnail" src={url} alt="" onError={() => setHasFailed(true)} /> : <Image />;
  if (hasFailed) return <p className="hint">The image cannot be shown.</p>;
  return url ? <img className="picture" src={url} alt={name} onError={() => setHasFailed(true)} /> : <p className="hint">Opening …</p>;
}

/** A file the model has created. */
export function CreatedFileCard({ data: file }: { data: FilePart }) {
  const messageId = useAuiState((s) => s.message.id);
  const isRunning = useAuiState((s) => s.message.status?.type === "running");
  const isWriting = isRunning && !file.isDone;
  const isTable = file.kind === "table";
  const label = isTable ? "Table" : "Document";
  return (
    <div className="file" data-state={isWriting ? "running" : "complete"}>
      <Card
        id={messageId + file.id}
        name={file.title}
        info={isWriting ? "Writing …" : file.isDone ? label : `${label}, incomplete`}
        icon={isTable ? <Table2 /> : <FileText />}
        opensItself={isWriting}
        actions={!isWriting && <Downloads file={file} />}
        preview={() => (
          <div className="page">{isTable ? <Table markdown={file.content} /> : <DocumentText text={file.content} isWriting={isWriting} />}</div>
        )}
      />
    </div>
  );
}

type CardProps = {
  id: string;
  name: string;
  info: string;
  icon: ReactNode;
  opensItself?: boolean;
  actions?: ReactNode;
  preview: false | ((target: { place?: string }) => ReactNode);
};

/** Card in the chat. While open, it draws its preview into the area next to the chat and so stays up to date. */
function Card({ id, name, info, icon, opensItself, actions, preview }: CardProps) {
  const { open, setOpen, panel } = useContext(PreviewContext);
  const isOpen = open?.id === id;

  useEffect(() => {
    if (opensItself && matchMedia("(min-width: 1100px)").matches) setOpen({ id });
  }, [opensItself]);
  useEffect(() => () => setOpen((now) => (now?.id === id ? undefined : now)), [id]);

  const content = (
    <>
      {icon}
      <span>
        <strong title={name}>{name}</strong>
        <span role="status">{info}</span>
      </span>
    </>
  );
  if (!preview) return <div className="card">{content}</div>;
  return (
    <>
      <button type="button" className="card" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? undefined : { id })}>
        {content}
      </button>
      {isOpen &&
        panel &&
        createPortal(
          <>
            <header>
              <strong title={name}>{name}</strong>
              {actions}
              <button className="icon" aria-label="Close preview" title="Close" onClick={() => setOpen(undefined)}>
                <X />
              </button>
            </header>
            <div className="body">{preview(open)}</div>
          </>,
          panel,
        )}
    </>
  );
}

function DownloadOriginal({ name, load }: { name: string; load: () => Promise<Blob | undefined> }) {
  const [isMissing, setIsMissing] = useState(false);
  const download = async () => {
    const file = await load().catch(() => undefined);
    if (file) saveAs(name, file);
    setIsMissing(!file);
  };
  return (
    <>
      {isMissing && <span className="danger" role="alert">Not available.</span>}
      <button className="icon" aria-label={`Download ${name}`} title="Download" onClick={download}>
        <Download />
      </button>
    </>
  );
}

/** The text of an uploaded file, exactly as the model gets it. */
function ReadText({ name, text, place, hint }: { name: string; text: string; place?: string; hint?: string }) {
  const target = useRef<HTMLElement>(null);
  useEffect(() => {
    // The braces matter: new browsers return something here that React would otherwise call as a cleanup function.
    target.current?.scrollIntoView({ block: "start" });
  }, [place]);
  // Building a long document takes time. That should not happen again with every key pressed in the chat.
  return useMemo(() => {
    const [start, ...parts] = text.split(PLACE);
    const pages = parts.flatMap((part, i) => (i % 2 ? [{ place: parts[i - 1], text: part }] : []));
    const show = (content: string) => (/\.(txt|csv)$/i.test(name) ? <div className="text">{content}</div> : <DocumentText text={content} isWriting={false} />);
    return (
      <>
        {hint && <p className="hint">{hint}</p>}
        {start?.trim() && <div className="page">{show(start)}</div>}
        {pages.map((p) => (
          <section key={p.place} className="page" data-found={p.place === place} ref={p.place === place ? target : undefined}>
            <small>{p.place}</small>
            {show(p.text)}
          </section>
        ))}
      </>
    );
  }, [name, text, place, hint]);
}

function Table({ markdown }: { markdown: string }) {
  const [head, ...rows] = toCells(parseTable(markdown));
  return (
    <div className="table">
      <table>
        <thead>
          <tr>{head?.map((cell, i) => <th key={i} className={rows[0]?.[i]?.value === undefined ? "" : "number"}>{cell.text}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {row.map((cell, k) => (
                <td key={k} className={cell.value === undefined ? "" : cell.formula ? "number sum" : "number"}>
                  {cell.text}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Downloads({ file }: { file: FilePart }) {
  const [isBusy, setIsBusy] = useState(false);
  const [problem, setProblem] = useState<string | void>();
  return (
    <>
      {problem && <span className="danger" role="alert">{problem}</span>}
      {Object.entries(formats[file.kind]).map(([name, download]) => (
        <button
          key={name}
          className="download"
          disabled={isBusy}
          title={`Download as ${name}`}
          onClick={async () => {
            setIsBusy(true);
            try {
              setProblem(await download(file));
            } catch (error) {
              console.error(error);
              setProblem("That did not work.");
            }
            setIsBusy(false);
          }}
        >
          {name}
        </button>
      ))}
    </>
  );
}

/** Link to a place in an uploaded file. If it does not exist, the model made it up. */
export function SourceLink({ name, place }: { name: string; place?: string }) {
  const { setOpen } = useContext(PreviewContext);
  const { current: project } = useContext(ProjectContext);
  const isIn = (file: StoredFile) => file.name === name && (!place || file.text.includes(`[${place}]`));
  const inChat = useAuiState((s) => {
    for (const message of s.thread.messages.toReversed()) {
      for (const attachment of message.attachments ?? []) {
        if (isIn(toFile(attachment))) return message.id + attachment.id;
      }
      const found = foundIn(message).find((file) => file.name === name && (!place || file.places.includes(place)));
      if (found) return previewId(found.id);
    }
  });
  const id = inChat ?? project?.files.find(isIn)?.id;
  if (!id) return <span className="unfounded" title="This place does not exist in the files.">Source not found</span>;
  return (
    <button className="source" title={`Open ${name}`} onClick={() => setOpen({ id, place })}>
      {place ? `${name}, ${place.replace("Page", "p.")}` : name}
    </button>
  );
}
