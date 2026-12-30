import type { AnswerPart } from "../server/answer.ts";

// Until December 2026, an answer was one text with tags for files and searches. It is translated when a chat is opened.

const GERMAN: Record<string, string> = { dokument: "document", tabelle: "table", suche: "search", websuche: "websearch" };

export function readOldAnswer(old: string): AnswerPart[] {
  // The very first version wrote German tags.
  const text = old.replace(/<(\/?)(dokument|tabelle|suche|websuche)( titel=| begriffe=|>)/g, (_, slash, tag, end) =>
    "<" + slash + GERMAN[tag] + end.replace("titel=", "title=").replace("begriffe=", "words="));

  const parts: AnswerPart[] = [];
  let end = 0;
  for (const match of text.matchAll(/<(document|table|search|websearch) (?:title|words)="([^"\n]*)">\n?([\s\S]*?)(\n?<\/\1>|$)/g)) {
    parts.push({ type: "text", text: text.slice(end, match.index) });
    const [all, kind, words, content, close] = match as unknown as [string, string, string, string, string];
    const id = String(match.index);
    if (kind === "document" || kind === "table") parts.push({ type: "file", id, kind, title: words, content, isDone: close !== "" });
    else if (close && kind === "search") parts.push({ type: "tool", id, name: "search_company_knowledge", state: "done", words, files: parseFound(content).map(({ id, name, places }) => ({ id: String(id), name: String(name), places: Array.isArray(places) ? places.map(String) : [] })) });
    else if (close) parts.push({ type: "tool", id, name: "search_web", state: "done", words, pages: parseFound(content).map(({ title, url }) => ({ title: String(title), url: String(url) })) });
    end = match.index + all.length;
  }
  return [...parts, { type: "text", text: text.slice(end) }];
}

function parseFound(json: string): Record<string, unknown>[] {
  try {
    const found = JSON.parse(json);
    return Array.isArray(found) ? found.filter((one) => one && typeof one === "object") : [];
  } catch {
    return [];
  }
}
