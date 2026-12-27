import type { Root } from "mdast";
import { parseTable, toCells } from "./table.ts";

// The converters are large. The browser only loads them on the first click.

type File = { title: string; content: string };

/** Downloads the file. If it is not complete, a note is returned. */
type Download = (file: File) => void | Promise<string | void>;

export const formats: Record<"document" | "table", Record<string, Download>> = {
  document: { Word: toWord, PDF: toPdf },
  table: { Excel: toExcel, CSV: toCsv },
};

async function toWord({ title, content }: File) {
  const { default: remarkDocx } = await import("remark-docx");
  const styles = { default: { document: { run: { font: "Calibri", size: 22 } } } };
  const { value } = await convert(content, remarkDocx, { title, styles, thematicBreak: "line", spacing: "6pt" });
  save(title, "docx", value);
}

async function toPdf({ title, content }: File) {
  const [{ default: remarkPdf }, fonts] = await Promise.all([import("remark-pdf"), loadFonts()]);
  const options = { title, lang: "en", fonts, margin: 56, spacing: 7, thematicBreak: "line", pageNumbers: true, styles: { default: { fontSize: 10.5 } } };
  // This font has no colorful emojis. The user is told about anything else that is missing.
  const { value, messages } = await convert(content.replace(/\p{Emoji_Presentation}\uFE0F?/gu, ""), remarkPdf, options);
  save(title, "pdf", value);
  if (messages.some((message) => String(message).includes("no glyph"))) return "Some characters are missing in the PDF.";
}

async function convert(markdown: string, plugin: any, options: object) {
  const [{ unified }, { default: remarkParse }, { default: remarkGfm }, { default: remarkBreaks }] = await Promise.all([
    import("unified"),
    import("remark-parse"),
    import("remark-gfm"),
    import("remark-breaks"),
  ]);
  const file = await unified().use(remarkParse).use(remarkGfm).use(remarkBreaks).use(boldTableHeads).use(plugin, options).process(markdown);
  return file as unknown as { value: Uint8Array<ArrayBuffer>; messages: unknown[] };
}

function boldTableHeads() {
  return (tree: Root) => {
    for (const node of tree.children) {
      if (node.type !== "table") continue;
      for (const cell of node.children[0]?.children ?? []) cell.children = [{ type: "strong", children: cell.children }];
    }
  };
}

/**
 * The fonts built into PDF only know Western European characters, "Yıldız" would become "Yldz".
 * woff instead of woff2 on purpose: with woff2 the library crashes on composed characters such as ä.
 */
const fontFiles = import.meta.glob<string>(
  [
    "../node_modules/@fontsource/noto-sans/files/noto-sans-{latin,latin-ext,cyrillic,greek}-{400,700}-{normal,italic}.woff",
    "../node_modules/@fontsource/noto-sans-math/files/noto-sans-math-latin-400-normal.woff",
    "../node_modules/@fontsource/noto-sans-symbols-2/files/noto-sans-symbols-2-symbols-400-normal.woff",
  ],
  { query: "?url", import: "default", eager: true, exhaustive: true },
);

async function loadFont(name: string) {
  const [, url] = Object.entries(fontFiles).find(([path]) => path.endsWith(`/${name}.woff`))!;
  return (await fetch(url)).arrayBuffer();
}

/** If the first font lacks a character, it comes from the next one that has it. */
function loadFonts() {
  const text = ["latin", "latin-ext", "cyrillic", "greek"].map(async (script) => {
    const styles = ["400-normal", "700-normal", "400-italic", "700-italic"];
    const [normal, bold, italic, bolditalic] = await Promise.all(styles.map((style) => loadFont(`noto-sans-${script}-${style}`)));
    return { name: script, normal, bold, italic, bolditalic };
  });
  const symbols = ["noto-sans-math-latin-400-normal", "noto-sans-symbols-2-symbols-400-normal"].map(async (name) => ({
    name,
    normal: await loadFont(name),
  }));
  return Promise.all([...text, ...symbols]);
}

async function toExcel({ title, content }: File) {
  const { default: writeExcelFile } = await import("write-excel-file/universal-single-thread");
  const rows = toCells(parseTable(content));
  const data = rows.map((row, i) =>
    row.map(({ text, value, sign, unit, decimals, formula }) => {
      const fontWeight = i === 0 || formula ? ("bold" as const) : undefined;
      if (value === undefined) return { value: text, type: String, fontWeight };
      const digits = decimals ? "." + "0".repeat(decimals) : "";
      return { value, type: Number, formula, fontWeight, format: `${sign ? `"${sign}"` : ""}#,##0${digits}${unit ? ` "${unit}"` : ""}` };
    }),
  );
  const columns = rows[0]!.map((_, i) => ({ width: Math.min(60, Math.max(10, ...rows.map((row) => (row[i]?.text.length ?? 0) + 3))) }));
  save(title, "xlsx", await writeExcelFile(data as any, { columns, stickyRowsCount: 1 }).toBlob());
}

function toCsv({ title, content }: File) {
  const lines = toCells(parseTable(content)).map((row) =>
    row
      .map(({ text, value }) => {
        // Excel would run text that starts like this as a formula.
        const safe = value === undefined && /^[=+\-@]/.test(text) ? "'" + text : text;
        return /[,"\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
      })
      .join(","),
  );
  // The first character tells Excel that the text is stored as UTF-8.
  save(title, "csv", "\uFEFF" + lines.join("\r\n"));
}

function save(title: string, extension: string, content: BlobPart) {
  saveAs(`${title.replace(/[\\/:*?"<>|]+/g, " ").trim() || "Document"}.${extension}`, new Blob([content]));
}

export function saveAs(name: string, content: Blob) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(content);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}
