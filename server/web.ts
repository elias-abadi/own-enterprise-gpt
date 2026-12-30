// Web search runs through a search service of our own (SearXNG). It asks several search engines,
// which only see its address and not who in the company is searching.
const address = process.env.WEB_SEARCH_URL?.replace(/\/$/, "");
export const hasWeb = Boolean(address);

const PAGES = 8;
export type Page = { title: string; url: string; text: string; date: string };

/** The user may read this word for word. */
export class WebError extends Error {}

export async function searchWeb(query: string, signal: AbortSignal): Promise<Page[]> {
  try {
    const search = new URLSearchParams({ q: query, format: "json", language: "en" });
    const response = await fetch(`${address}/search?${search}`, { signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) });
    if (!response.ok) throw new Error(`Response ${response.status}`);
    const { results = [], unresponsive_engines = [] } = (await response.json()) as { results?: any[]; unresponsive_engines?: unknown[] };
    if (results.length === 0 && unresponsive_engines.length > 0) throw new Error("No search engine answered");
    return results
      .filter((p) => /^https?:\/\//.test(p?.url) && URL.canParse(p.url) && p.title)
      .slice(0, PAGES)
      .map((p) => ({ title: String(p.title), url: p.url, text: String(p.content ?? ""), date: String(p.publishedDate ?? "").slice(0, 10) }));
  } catch (error) {
    signal.throwIfAborted();
    // Without the search terms, they do not belong in a log.
    console.error("Web search not reachable:", (error as Error).message);
    throw new WebError("Web search is not available right now. Try again later or switch it off.");
  }
}
