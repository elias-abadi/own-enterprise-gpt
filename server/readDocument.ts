import { readFileSync } from "node:fs";
import { parentPort, workerData } from "node:worker_threads";

// Runs in a worker thread of its own, see files.ts.

/**
 * info appears below the file name in the interface. images lists the places the model gets as an image,
 * for example "Page 2". Empty means: the whole file is an image. The browser makes the images, see images.ts.
 */
export type Document = { text: string; info: string; images?: string[] };

const { type, bytes, seesImages } = workerData as { type: string; bytes: Uint8Array; seesImages: boolean };
const readers: Record<string, (bytes: Uint8Array) => Promise<Document>> = {
  pdf: readPdf,
  docx: readWord,
  pptx: readSlides,
  xlsx: readSheets,
};
parentPort!.postMessage(await (readers[type] ?? readText)(bytes));

/** Both libraries are WebAssembly: they run sandboxed and need no other program. */
function wasm(name: string, file: string) {
  return { module_or_path: readFileSync(new URL(file, import.meta.resolve(name))) };
}

async function readPdf(bytes: Uint8Array): Promise<Document> {
  const { default: init, LiteParse } = await import("@llamaindex/liteparse-wasm");
  await init(wasm("@llamaindex/liteparse-wasm", "liteparse_wasm_bg.wasm"));

  // Without keepHeadersFooters, titles that the library takes for page headers would be missing too.
  const parser = new LiteParse({ outputFormat: "markdown", imageMode: "off", ocrEnabled: false, keepHeadersFooters: true });
  const pages = await parser.isComplex(bytes);
  const parsed = await parser.parse(bytes);
  // A scan can still contain some text, for example a page number or a stamp.
  const maxText = seesImages ? 100 : 0;
  const scanned = pages.filter((p) => p.textLength <= maxText && (p.hasSubstantialImages || p.fullPageImage)).map((p) => p.pageNumber);
  const showsScans = seesImages && scanned.length > 0;
  const isEmpty = !showsScans && !parsed.pages.some((page) => page.markdown.trim());
  // The page numbers let the model name its sources.
  const toText = (page: number, text: string) => {
    const note = showsScans && scanned.includes(page) ? "This page is available as an image.\n\n" : "";
    return `[Page ${page}]\n\n${note}${text.trim()}`;
  };
  const text = isEmpty ? "" : parsed.pages.map((page) => toText(page.pageNum, page.markdown)).join("\n\n");

  const count = pages.length === 1 ? "1 page" : `${pages.length} pages`;
  if (showsScans) {
    const info = scanned.length === pages.length ? `${count}, scanned` : `${count}, davon ${scanned.length} als Bild`;
    return { text, info, images: scanned.map((page) => `Page ${page}`) };
  }
  if (scanned.length === 0 || scanned.length === pages.length) return { text, info: count };
  // The model has to know too that something is missing. Otherwise its answer would seem complete.
  return {
    text: `[These pages are scans and are missing here: ${scanned.join(", ")}]\n\n${text}`,
    info: `${count}, ${scanned.length} of them scanned and not readable`,
  };
}

async function readWord(bytes: Uint8Array): Promise<Document> {
  const { content = "" } = await readOffice(bytes, "wordprocessingml.document");
  return { text: content, info: "Word" };
}

async function readSlides(bytes: Uint8Array): Promise<Document> {
  const { pages = [] } = await readOffice(bytes, "presentationml.presentation");
  const slides = pages.map(({ pageNumber, content, speakerNotes }) => {
    // The notes often end with the number of the slide.
    const notes = speakerNotes?.replace(new RegExp(`\\s*\\b${pageNumber}$`), "").trim();
    const text = [content.trim(), notes && `Notes: ${notes}`].filter(Boolean).join("\n\n");
    return text && `[Slide ${pageNumber}]\n\n${text}`;
  });
  return { text: slides.filter(Boolean).join("\n\n"), info: pages.length === 1 ? "1 slide" : `${pages.length} slides` };
}

async function readSheets(bytes: Uint8Array): Promise<Document> {
  const { pages = [] } = await readOffice(bytes, "spreadsheetml.sheet");
  const sheets = pages.map(({ sheetName, content }) => {
    const [heading, ...rows] = content.trim().split("\n");
    const table = rows.join("\n").trim();
    const note = heading!.endsWith(" (hidden)") ? "This sheet is hidden in Excel.\n\n" : "";
    return table && `[Sheet ${sheetName}]\n\n${note}${table}`;
  });
  return { text: sheets.filter(Boolean).join("\n\n"), info: pages.length === 1 ? "1 sheet" : `${pages.length} sheets` };
}

type OfficePage = { pageNumber: number; content: string; sheetName?: string; speakerNotes?: string };

async function readOffice(bytes: Uint8Array, format: string) {
  const xberg = await import("@xberg-io/xberg-wasm");
  await xberg.default(wasm("@xberg-io/xberg-wasm", "xberg_wasm_bg.wasm"));

  const config = xberg.WasmExtractionConfig.default();
  config.outputFormat = "markdown";
  config.escapeMarkdown = false;
  config.disableOcr = true;
  config.pages = new xberg.WasmPageConfig(true);
  const mime = `application/vnd.openxmlformats-officedocument.${format}`;
  const { results, errors } = await xberg.extract(xberg.WasmExtractInput.fromBytes(bytes, mime), config);
  if (errors?.length || !results?.[0]) throw new Error("Office file not readable");
  return results[0] as { content?: string; pages?: OfficePage[] };
}

async function readText(bytes: Uint8Array): Promise<Document> {
  // This is how Excel ("Unicode Text") and older Windows programs save, for example.
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : undefined;
  if (utf16) return { text: new TextDecoder(utf16).decode(bytes), info: "Text" };
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), info: "Text" };
  } catch {
    // Older Windows files, otherwise umlauts would be broken.
    return { text: new TextDecoder("windows-1252").decode(bytes), info: "Text" };
  }
}
