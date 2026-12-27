import assert from "node:assert/strict";
import { test } from "node:test";
import { dayGroup } from "../web/dates.ts";
import { splitAnswer, textForModel, textOf } from "../web/files.ts";

test("groups chats by calendar days", () => {
  const now = new Date(2026, 11, 26, 0, 30);
  const groups = [
    [new Date(2026, 11, 26, 0, 5), "Today"],
    [new Date(2026, 11, 25, 23, 59), "Yesterday"],
    [new Date(2026, 11, 19), "Last 7 days"],
    [new Date(2026, 10, 26), "Last 30 days"],
    [new Date(2026, 10, 25), "Older"],
    [undefined, "Today"],
  ] as const;
  for (const [date, group] of groups) assert.equal(dayGroup(date, now), group);
});

const answer = [
  "Before.\n\n",
  '<search words="vacation">[{"id":"1","name":"Vacation.md","places":[""]}]</search>',
  '\n\n<websearch words="minimum wage">[{"title":"A","url":"https://example.org"}]</websearch>',
  "\n\nIs 3 < 5? Yes.\n\n",
  '<document title="Letter"># Hello\n\nText</document>',
  "\n\nAfter.",
].join("");

test("splits an answer into its parts and puts them together again", () => {
  const parts = splitAnswer(answer) as any[];
  assert.deepEqual(parts.map((part) => part.name ?? part.type), ["text", "search", "web", "text", "file", "text"]);
  const again = splitAnswer(textOf({ content: parts as any })) as any[];
  // Blank lines at the edges may change, they are not visible.
  const trimmed = (all: any[]) => all.map((part) => (part.type === "text" ? part.text.trim() : part));
  assert.deepEqual(trimmed(again), trimmed(parts));
});

test("never shows half a tag while writing", () => {
  for (let length = 1; length <= answer.length; length++) {
    for (const part of splitAnswer(answer.slice(0, length)) as any[]) {
      if (part.type === "text") assert.doesNotMatch(part.text, /<\/?(se|web|doc)|words=|title=/, answer.slice(0, length).slice(-30));
    }
  }
});

test("earlier searches and source numbers are not sent to the model again", () => {
  const content = splitAnswer(`${answer} That is right [Web 1, Web 2].`) as any;
  const text = textForModel({ role: "assistant", content });
  assert.doesNotMatch(text, /example\.org|Vacation\.md|\[Web/);
  assert.match(text, /That is right/);
});
