import type { Worksheet, XlsxViewer, XlsxWorkbook } from "@silurus/ooxml/xlsx";
import { type ReactNode, useEffect, useRef, useState } from "react";
import "pdfjs-dist/web/pdf_viewer.css";
import { openPdf } from "./pdf.ts";

type Props = {
  name: string;
  /** The file itself, or undefined if the server does not have it. */
  load: () => Promise<Blob | undefined>;
  /** A new object with every click on a source, so that the second click jumps there again. */
  target: { place?: string };
  fallback: ReactNode;
};

/** Shows an uploaded file the way it really looks. */
export function Original({ name, load, target, fallback }: Props) {
  const [file, setFile] = useState<Blob>();
  const [hasFailed, setHasFailed] = useState(false);
  const fail = (error?: unknown) => {
    if (error) console.error(error);
    setHasFailed(true);
  };

  useEffect(() => {
    let isClosed = false;
    load().then((blob) => !isClosed && (blob ? setFile(blob) : fail()), (error) => !isClosed && fail(error));
    return () => void (isClosed = true);
  }, []);

  if (hasFailed) return fallback;
  if (!file) return <p className="hint">Opening …</p>;
  // Also files with macros (.xlsm) and templates (.dotx).
  const type = name.split(".").pop()!.toLowerCase().replace(/^xl.*/, "xlsx").replace(/^p[op].*/, "pptx");
  return type === "pdf" ? (
    <Pdf file={file} target={target} onError={fail} />
  ) : (
    <Office file={file} type={type} target={target} onError={fail} />
  );
}

/** Calls fit whenever the width changes. */
function onResize(element: HTMLElement, fit: () => void) {
  const observer = new ResizeObserver(fit);
  observer.observe(element);
  return () => observer.disconnect();
}

function Pdf({ file, target, onError }: { file: Blob; target: Props["target"]; onError: (error: unknown) => void }) {
  const container = useRef<HTMLDivElement>(null);
  const [goTo, setGoTo] = useState<(page: number) => void>();

  useEffect(() => {
    const cleanups: (() => void)[] = [];
    let isClosed = false;
    (async () => {
      const task = await openPdf(file);
      // This part looks for pdfjs in the global scope when it loads, so it has to come afterwards.
      const [{ AnnotationMode }, { EventBus, LinkTarget, PDFLinkService, PDFViewer }] = await Promise.all([import("pdfjs-dist"), import("pdfjs-dist/web/pdf_viewer.mjs")]);
      if (isClosed) return void task.destroy();
      cleanups.push(() => void task.destroy());
      const eventBus = new EventBus();
      const linkService = new PDFLinkService({ eventBus, externalLinkTarget: LinkTarget.BLANK });
      const viewer = new PDFViewer({
        container: container.current!,
        eventBus,
        linkService,
        // Links work, form fields stay as they are.
        annotationMode: AnnotationMode.ENABLE,
      });
      linkService.setViewer(viewer);
      eventBus.on("pagesinit", () => {
        const fit = () => (viewer.currentScaleValue = "page-width");
        fit();
        cleanups.push(onResize(container.current!, fit));
        setGoTo(() => (page: number) => viewer.scrollPageIntoView({ pageNumber: page }));
      });
      const pdf = await task.promise;
      if (isClosed) return;
      linkService.setDocument(pdf);
      viewer.setDocument(pdf);
    })().catch((error) => !isClosed && onError(error));
    return () => {
      isClosed = true;
      for (const cleanup of cleanups) cleanup();
    };
  }, [file]);

  useEffect(() => {
    if (target.place) goTo?.(numberIn(target.place));
  }, [goTo, target]);

  return (
    <div className="original" ref={container} tabIndex={0}>
      <div className="pdfViewer" />
    </div>
  );
}

/** Word, Excel and PowerPoint. The library only draws pictures, so nothing in the file can be executed. */
function Office({ file, type, target, onError }: { file: Blob; type: string; target: Props["target"]; onError: (error: unknown) => void }) {
  const container = useRef<HTMLDivElement>(null);
  const [goTo, setGoTo] = useState<(place: string) => void>();

  useEffect(() => {
    let isClosed = false;
    let close = () => {};
    const element = container.current!;
    // The work happens in a worker thread, so that the chat stays smooth.
    const options = { mode: "worker", regionalFormat: "en-US", onError } as const;
    (async () => {
      const source = await file.arrayBuffer();
      if (type === "xlsx") {
        const { XlsxViewer } = await import("@silurus/ooxml/xlsx");
        if (isClosed) return;
        const viewer = new XlsxViewer(element, { ...options, onSheetChange: () => widenColumns(viewer) });
        close = () => viewer.destroy();
        await viewer.load(source);
        if (!isClosed) setGoTo(() => (place: string) => viewer.goToSheet(viewer.sheetNames.indexOf(place.replace("Sheet ", ""))));
      } else if (type === "pptx") {
        const { PptxScrollViewer } = await import("@silurus/ooxml/pptx");
        if (isClosed) return;
        const viewer = new PptxScrollViewer(element, { ...options, enableTextSelection: true });
        close = () => viewer.destroy();
        await viewer.load(source);
        if (!isClosed) setGoTo(() => (place: string) => viewer.scrollToSlide(numberIn(place) - 1));
      } else {
        const { DocxScrollViewer } = await import("@silurus/ooxml/docx");
        if (isClosed) return;
        const viewer = new DocxScrollViewer(element, { ...options, enableTextSelection: true });
        close = () => viewer.destroy();
        await viewer.load(source);
      }
    })().catch((error) => !isClosed && onError(error));
    return () => {
      isClosed = true;
      close();
    };
  }, [file]);

  useEffect(() => {
    if (target.place) goTo?.(target.place);
  }, [goTo, target]);

  return <div className="original" ref={container} />;
}

/**
 * The library cuts off numbers that are too long, 21,000 becomes 1,000. So they get enough room here.
 * The square brackets reach for something internal: the same function as dragging a column with the mouse.
 * If it disappears in a new version, the type check reports it.
 */
function widenColumns(viewer: XlsxViewer) {
  const sheet = viewer["currentWorksheet"] as Worksheet | undefined;
  const workbook = viewer["workbook"] as XlsxWorkbook;
  if (!sheet) return;
  const merged = new Set(sheet.mergeCells.map((m) => `${m.top}:${m.left}`));
  const widths = new Map<number, number>();
  for (const { cells } of sheet.rows) {
    for (const cell of cells) {
      if (cell.value.type !== "number" || sheet.colHidden?.[cell.col] || merged.has(`${cell.row}:${cell.col}`)) continue;
      // The width counts in digits, plus some margin.
      const needed = workbook.cellText(sheet, cell).length + 2;
      const range = sheet.colWidthRanges?.find((r) => cell.col >= r.min && cell.col <= r.max);
      const width = widths.get(cell.col) ?? sheet.colWidths[cell.col] ?? range?.width ?? sheet.defaultColWidth;
      if (width > 0 && width < needed) widths.set(cell.col, needed);
    }
  }
  for (const [column, width] of widths) {
    sheet.colWidths[column] = width;
    viewer["recordSizeOverride"]("col", column, width * 7 + 5);
  }
  if (widths.size > 0) viewer.relayout();
}

const numberIn = (place: string) => Number(place.match(/\d+/)?.[0]);
