import assert from "node:assert/strict";
import { test } from "node:test";
import { type AnswerEvent, thinkingSplitter } from "../server/answer.ts";
import { documentWriter } from "../server/documents.ts";
import { addEvent, type Answer, enqueue, partsOf, take, toAnswer, toContent } from "../web/answer.ts";
import { dayGroup } from "../web/dates.ts";
import { textForModel } from "../web/files.ts";
import { readOldAnswer } from "../web/oldAnswers.ts";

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

const EVENTS: AnswerEvent[] = [
  { type: "model", name: "test" },
  { type: "thinking", text: "Let me " },
  { type: "thinking", text: "see." },
  { type: "tool", id: "search1", name: "search_company_knowledge", state: "running", words: "vacation", files: [] },
  { type: "tool", id: "search1", name: "search_company_knowledge", state: "done", words: "vacation", files: [{ id: "1", name: "Vacation.md", places: [""] }] },
  { type: "text", text: "Is <document> a tag? " },
  { type: "text", text: "Not here [Web 1, Web 2]." },
  { type: "file", id: "file1", kind: "document", title: "Letter", add: "# Hello", isDone: false },
  { type: "file", id: "file1", kind: "document", title: "Letter", add: "\n\nThis is the text", isDone: true },
  { type: "text", text: "After." },
  { type: "usage", usage: { input: 10, output: 5 } },
  { type: "done" },
];
const answer = EVENTS.reduce(addEvent, { parts: [] } as Answer);

test("puts an answer together and keeps it the same through display and storage", () => {
  assert.deepEqual(answer.parts.map((part) => part.type), ["thinking", "tool", "text", "file", "text"]);
  assert.equal((answer.parts[3] as any).content, "# Hello\n\nThis is the text");
  const { parts, ...custom } = answer;
  assert.deepEqual(toAnswer({ content: toContent(parts), metadata: { custom } } as any), answer);
});

test("shows only whole words at every pace and ends with the same answer", () => {
  for (const pace of [1, 5, 12, Infinity]) {
    const waiting: AnswerEvent[] = [];
    let shown: Answer = { parts: [] };
    EVENTS.forEach((event, i) => {
      enqueue(waiting, event);
      shown = take(waiting, pace, i < EVENTS.length - 1).reduce(addEvent, shown);
      // A file is cut at words too, only its last piece may end anywhere.
      for (const part of shown.parts) {
        if (part.type === "text" && !answer.parts.some((p) => p.type === "text" && p.text === part.text)) assert.match(part.text, /\s$/);
      }
    });
    for (let i = 0; waiting.length > 0; i++) {
      assert.ok(i < 100, "It has to end.");
      shown = take(waiting, pace, false).reduce(addEvent, shown);
    }
    assert.deepEqual(shown, answer);
  }
});

test("thinking that a server leaves in the text is recognized in pieces of any size", () => {
  const read = (text: string, size: number) => {
    const split = thinkingSplitter();
    const events = (text.match(new RegExp(`[^]{1,${size}}`, "g")) ?? []).flatMap((piece) => split(piece));
    const all = [...events, ...split("", true)];
    const join = (type: string) => all.map((event: any) => (event.type === type ? event.text : "")).join("");
    return [join("thinking"), join("text")];
  };
  for (const size of [1, 3, 8, 100]) {
    assert.deepEqual(read("\n<think>Is 3 < 5?</think>\n\nYes.", size), ["Is 3 < 5?", "Yes."]);
    assert.deepEqual(read("<think>cut off", size), ["cut off", ""]);
    assert.deepEqual(read("The tag <think> is text.", size), ["", "The tag <think> is text."]);
    assert.deepEqual(read("<thin", size), ["", "<thin"]);
  }
});

test("a table is right in every order of its fields, and an empty call creates no file", () => {
  const args = { columns: ["Item", "Amount"], rows: [["Rent", "1200"], ["Power", "300"]], totals: ["Amount"], title: "Costs" };
  const orders = [["title", "columns", "rows", "totals"], ["rows", "columns", "title", "totals"], ["title", "rows", "totals", "columns"]] as const;
  for (const order of orders) {
    const write = documentWriter("create_table", "file1");
    const json = JSON.stringify(Object.fromEntries(order.map((key) => [key, args[key]])));
    const events = [...json].flatMap((letter) => write(letter)).concat(write("", true));
    const [file] = events.reduce(addEvent, { parts: [] } as Answer).parts as any[];
    assert.equal(file.content, "| Item | Amount |\n| --- | --- |\n| Rent | 1200 |\n| Power | 300 |\n| Total | =SUM(B2:B3) |", order.join());
  }
  assert.deepEqual(documentWriter("create_document", "file1")("{}", true), []);
});

test("a step that was interrupted is not stored as running", () => {
  const { parts } = EVENTS.slice(0, 4).reduce(addEvent, { parts: [] } as Answer);
  const stored = toAnswer({ content: toContent(parts), metadata: { custom: {} } } as any);
  assert.equal((stored.parts[1] as any).state, "failed");
});

test("the model gets its text and files again, but no thinking, searches or source numbers", () => {
  const text = textForModel({ role: "assistant", content: toContent(answer.parts) });
  assert.doesNotMatch(text, /Let me|Vacation\.md|\[Web/);
  assert.match(text, /Not here\.[^]*<document title="Letter">\n# Hello[^]*After\./);
});

test("answers from earlier versions can still be opened", () => {
  const old = 'Before.\n\n<suche begriffe="B">[{"id":"1","name":"A.md","places":[""]}]</suche>\n\n<websearch words="C">[{"title":"A","url":"https://example.org"}]</websearch><dokument titel="A">\nHello\n</dokument>After.<table title="T">\n| a |';
  const parts = partsOf({ content: toContent(readOldAnswer(old)) });
  assert.deepEqual(parts.map((part: any) => [part.type, part.words ?? part.title ?? part.text.trim(), part.isDone ?? part.state]), [
    ["text", "Before.", undefined], ["tool", "B", "done"], ["tool", "C", "done"], ["file", "A", true], ["text", "After.", undefined], ["file", "T", false],
  ]);
  assert.deepEqual((parts[1] as any).files[0].name, "A.md");
  assert.equal((parts[3] as any).content, "Hello");
});
