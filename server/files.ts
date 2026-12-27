import type { Context } from "hono";
import { Worker } from "node:worker_threads";
import type { Document } from "./readDocument.ts";

const MAX_SECONDS = 60;

/** Whether the model can read images is something only the person setting it up knows. */
const seesImages = process.env.MODEL_IMAGES === "true";

export const READABLE = ["pdf", "docx", "xlsx", "pptx", "txt", "md", "csv"];
export const typeOf = (name: string) => name.split(".").pop()!.toLowerCase();

/** Reads a file and returns its text. It is only stored once the user sends the question, see chats.ts. */
export async function readFile(c: Context) {
  const upload = await readUpload(c);
  return upload instanceof Response ? upload : c.json(upload.document);
}

/** The uploaded file with its text, or the response explaining why it did not work. */
export async function readUpload(c: Context): Promise<Response | { file: File; document: Document }> {
  const file = (await c.req.formData().catch(() => null))?.get("file");
  if (!(file instanceof File)) return c.text("No file arrived.", 400);

  if (file.size === 0) return c.text("The file is empty.", 422);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const { type, problem } = detect(file.name, bytes);
  if (problem) return c.text(problem, 415);
  if (type === "picture") {
    if (!seesImages) return c.text("The model cannot read images.", 415);
    return { file, document: { text: "", info: "Image", images: [""] } };
  }

  try {
    const document = await readInWorker(type, bytes, seesImages);
    if (!document.text.trim()) return c.text("No readable text. The file may be a scan.", 422);
    return { file, document };
  } catch (error) {
    // Only the cause, never the file name or content.
    console.error("File not readable:", (error as Error).message);
    return c.text("Not readable. The file may be damaged or have a password.", 422);
  }
}

/** The content decides, not the extension. So misnamed files, files with macros and text files of all kinds work too. */
function detect(name: string, bytes: Uint8Array): { type: string; problem?: string } {
  const content = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const start = content.toString("latin1", 0, 1024);
  // The interface recognizes images by their extension, so both have to match here.
  const isPicture = /\.(png|jpe?g|jfif|webp|gif)$/i.test(name);
  if (isPicture && /^(\x89PNG|\xFF\xD8\xFF|GIF8|RIFF.{4}WEBP)/s.test(start)) return { type: "picture" };
  if (start.includes("%PDF-")) return { type: "pdf" };
  if (start.startsWith("PK")) {
    // Modern Office files are ZIP archives. The names inside reveal the program.
    if (content.includes("word/document")) return { type: "docx" };
    if (content.includes("ppt/presentation")) return { type: "pptx" };
    if (content.includes("xl/workbook")) return { type: "xlsx" };
  }
  if (start.startsWith("\xD0\xCF\x11\xE0")) {
    if (content.includes(Buffer.from("EncryptedPackage", "utf16le"))) return { type: "", problem: "The file has a password. Please save it without one." };
    return { type: "", problem: "Old format. Please save it again in Office, for example as .docx or .xlsx." };
  }
  if (/^.{4}ftyp(hei|hev|mif1|msf1)/s.test(start)) return { type: "", problem: "HEIC photos do not work yet. Please save it as JPG." };
  if (start.startsWith("{\\rtf")) return { type: "", problem: "Please save it as a Word file (.docx)." };
  // Text contains no null bytes, except in UTF-16.
  const isText = /^(\xFF\xFE|\xFE\xFF)/.test(start) || !content.includes(0);
  if (isPicture) return { type: "", problem: "Not readable. The image may be damaged." };
  if (isText && !start.startsWith("PK")) return { type: "text" };
  const images = seesImages ? "images (JPG, PNG, WebP) " : "";
  // A known extension with unknown content usually means: damaged.
  if (READABLE.includes(typeOf(name))) return { type: "", problem: "Not readable. The file may be damaged." };
  return { type: "", problem: `Supported are PDF, Word, Excel, PowerPoint, ${images}and text files.` };
}

/** A separate worker thread: a broken or huge file can neither block nor crash the server. */
export function readInWorker(type: string, bytes: Uint8Array, seesImages: boolean) {
  return new Promise<Document>((resolve, reject) => {
    const worker = new Worker(new URL("./readDocument.ts", import.meta.url), { workerData: { type, bytes, seesImages } });
    const timer = setTimeout(() => {
      reject(new Error("Timed out"));
      worker.terminate();
    }, MAX_SECONDS * 1000);
    // With node --watch, Node also reports here which files were loaded. Only a document is a result.
    worker.on("message", (message) => typeof message?.text === "string" && resolve(message));
    worker.once("error", reject);
    worker.once("exit", () => {
      clearTimeout(timer);
      reject(new Error("Ended without a result"));
    });
  });
}
