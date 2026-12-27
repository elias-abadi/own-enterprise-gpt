import { useAuiState } from "@assistant-ui/react";
import { MarkdownTextPrimitive, type MarkdownTextPrimitiveProps } from "@assistant-ui/react-markdown";
import { Check, Copy } from "lucide-react";
import { type ComponentProps, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import remend from "remend";
import { SourceLink } from "./Files.tsx";
import { WEB_SOURCE } from "./files.ts";
import { WebLink } from "./Knowledge.tsx";

/** The answer in the chat. */
export function Markdown() {
  const status = useAuiState((s) => s.message.status?.type);
  return (
    <MarkdownTextPrimitive
      preprocess={status === "running" ? tidyWhileWriting : status === "incomplete" ? closeOpenMarks : unwrapSources}
      // askModel.ts sets the pace, so there is no additional typing effect here.
      smooth={false}
      {...settings}
      rehypePlugins={withSources}
    />
  );
}

/** A document in the preview. */
export function DocumentText({ text, isWriting }: { text: string; isWriting: boolean }) {
  return <ReactMarkdown {...settings}>{isWriting ? tidyWhileWriting(text) : text}</ReactMarkdown>;
}

const ENDING = String.raw`\.(?:pdf|do[ct][xm]|p[op]t[xm]|xl[st][xm]|txt|md|csv|json|xml|html?|log|eml|png|jpe?g|jfif|webp|gif)`;
const PLACE = String.raw`(?:Pages?|Slides?) \d+(?:(?:, | and | to |[-–])(?:Page |Slide )?\d+)*|Sheet [^[\]()]+`;
const SOURCE = new RegExp(String.raw`\[([^[\]]+${ENDING})(?:, (${PLACE}))?\]`, "i");
const CODE = "```[^]*?(?:```|$)|`[^`\n]+`";
const LINKED_SOURCE = new RegExp(String.raw`${CODE}|\[([^[\]]+)\]\(([^[\]()/]+${ENDING}(?:, (?:${PLACE}))?)\)`, "gi");

/** Small models sometimes write a source as a link: [Manual](manual.pdf, Page 1) becomes Manual [manual.pdf, Page 1]. */
const unwrapSources = (text: string) => text.replace(LINKED_SOURCE, (all, title, source) => (source ? `${title} [${source}]` : all));

/** Closes open marks such as **, so that they are not visible for a moment while writing. */
const closeOpenMarks = (text: string) => remend(unwrapSources(text), { linkMode: "text-only" });

/** A table first appears with its header and then row by row, never as half a text with dashes. */
function tidyWhileWriting(text: string) {
  const withoutHalfRow = text.replace(/(^|\n)\|[^\n]*$/, "$1");
  return closeOpenMarks(withoutHalfRow.replace(/((?:^|\n)(?!\|)[^\n]*\n)\|[^\n]*\n?$/, "$1"));
}

type Node = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: Node[] };

const element = (tagName: string, properties: Record<string, unknown>, value: string): Node => ({
  type: "element",
  tagName,
  properties,
  children: [{ type: "text", value }],
});

/** Builds new elements from every piece of text. Code stays as it is. */
const replaceText = (replace: (text: string) => Node[]) => () => {
  const visit = (node: Node) => {
    if (node.tagName === "pre" || node.tagName === "code" || node.tagName === "cite") return;
    node.children = node.children?.flatMap((child) => {
      if (child.type === "text" && child.value?.trim()) return replace(child.value);
      visit(child);
      return [child];
    });
  };
  return visit;
};

/** Wraps every word in an element of its own, so that style.css can fade in new words. */
const wrapWords = replaceText((text) => text.split(/(?<=\s)(?=\S)/).map((word) => element("span", { className: ["word"] }, word)));


/** Turns [quote.pdf, Page 2] into a link that opens the file at that place. */
const linkSources = replaceText((text) =>
  text
    .split(/(\[[^[\]]+\])/)
    .filter(Boolean)
    .flatMap((part) => {
      if (WEB_SOURCE.test(part)) return part.match(/\d+/g)!.map((number) => element("cite", { "data-web": number }, part));
      const [, name, place] = part.match(SOURCE) ?? [];
      if (!name) return { type: "text", value: part };
      // "Page 1 and 3" becomes two links.
      const places = place && !place.startsWith("Sheet") ? place.match(/\d+/g)!.map((number) => `${place.match(/Page|Slide/i)![0]} ${number}`) : [place];
      return places.map((one) => element("cite", { "data-name": name, "data-place": one }, part));
    }),
);

/** A code block with its own copy button. */
function Code(props: ComponentProps<"pre">) {
  const pre = useRef<HTMLPreElement>(null);
  const [isCopied, setIsCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(pre.current!.innerText.trimEnd());
    setIsCopied(true);
    setTimeout(() => setIsCopied(false), 2000);
  };
  return (
    <div className="code">
      <pre {...props} ref={pre} />
      <button className="icon" aria-label="Copy code" title="Copy code" onClick={() => void copy().catch(() => {})}>
        {isCopied ? <Check /> : <Copy />}
      </button>
    </div>
  );
}

// Kept outside so that they stay the same. Otherwise React rebuilds the text at every step.
const settings = {
  // Models often use single line breaks, for example in addresses. Without remarkBreaks they would be lost.
  remarkPlugins: [remarkGfm, remarkBreaks],
  rehypePlugins: [wrapWords],
  // Images would be loaded from the internet and could give away data in the process.
  disallowedElements: ["img"],
  components: {
    // Links open in a new tab, otherwise the chat would be gone.
    a: ({ node, ...props }) => <a {...props} target="_blank" rel="noreferrer" />,
    pre: ({ node, ...props }) => <Code {...props} />,
    table: ({ node, ...props }) => (
      <div className="table">
        <table {...props} />
      </div>
    ),
    cite: ({ node }) =>
      node?.properties["data-web"] ? <WebLink number={Number(node.properties["data-web"])} /> : <SourceLink name={String(node?.properties["data-name"])} place={node?.properties["data-place"] as string | undefined} />,
  } satisfies MarkdownTextPrimitiveProps["components"],
};
const withSources = [linkSources, wrapWords];
