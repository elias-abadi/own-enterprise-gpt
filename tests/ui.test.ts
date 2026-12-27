import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { browserPath, openBrowser } from "./browser.ts";
import { sent, start } from "./start.ts";

// Clicks through the built interface. `npm test` builds it first.

const options = { skip: !browserPath && "No Chrome or Edge found. Set the path with BROWSER." };
let app: Awaited<ReturnType<typeof start>>;
let page: Awaited<ReturnType<typeof openBrowser>>;
before(async () => {
  if (!browserPath) return;
  app = await start();
  page = await openBrowser(app.url);
});
after(async () => {
  await page?.close();
  await app?.stop();
});
beforeEach(() => page?.open());
afterEach(() => assert.deepEqual(page?.problems.splice(0) ?? [], []));

const ANSWER = "This is the answer.";
/** The answer is only finished once the buttons are below it. */
const answers = (count: number) => page.until(`document.querySelectorAll(".answer .actions [aria-label=Copy]").length === ${count}`, `There are not ${count} finished answers.`);
/** Rename and delete only appear under the mouse. */
const clickInRow = async (row: string, action: string) => {
  await page.hover(row, LIST);
  await page.click(`${action} ${row}`, LIST);
};
const LIST = "nav.chats";
const PREVIEW = "aside.preview";

test("ask, reload, ask again", options, async () => {
  await page.type("Question", "What is a fox?");
  await page.press("Enter");
  await page.see(ANSWER);
  await answers(1);
  await page.see("Today", LIST);
  await page.open();
  await page.click("What is a fox?", LIST);
  await page.see(ANSWER);
  await page.ask("And a badger?");
  await answers(2);
  assert.match(JSON.stringify(sent.model.at(-1).messages), /fox.*the answer.*badger/);
});

test("rename, find and delete a chat", options, async () => {
  await page.ask("Where do hedgehogs live?");
  await page.see(ANSWER);
  await clickInRow("Where do hedgehogs live?", "Rename");
  await page.type("New name", "Garden animals");
  await page.press("Enter");
  await page.see("Garden animals", LIST);
  await page.type("Search chats", "hedgehog");
  await page.see("Where do hedgehogs live?", `${LIST} .found`);
  await page.type("Search chats", "doesnotexist");
  await page.see("Nothing found.", LIST);
  await page.open();
  await clickInRow("Garden animals", "Delete");
  await page.click("Cancel", LIST);
  await page.see("Garden animals", LIST);
  await clickInRow("Garden animals", "Delete");
  await page.click("Delete", LIST);
  await page.gone("Garden animals");
  await page.open();
  await page.see("New project", LIST);
  await page.gone("Garden animals");
});

test("stop an answer, regenerate it and edit the question", options, async () => {
  await page.ask("SLOWLY please");
  await page.see("word3");
  await page.click("Stop");
  await page.see("Stopped");
  await page.click("Regenerate");
  await page.see("word3", ".answer");
  await page.click("Stop");
  await page.see("2/2");
  await page.click("Edit question");
  await page.type("Edit question", "Now quickly", ".editing");
  await page.click("Send", ".editing");
  await page.see(ANSWER);
  await page.click("Previous version", ".question");
  await page.see("SLOWLY please", ".question");
});

test("attach files, view them and open them as a source", options, async () => {
  await page.choose("Attach file", "quote.pdf", "revenue.xlsx", "diagram.png", "strategy.pptx", "policy.docx");
  await page.see("2 pages", ".composer");
  await page.see("3 slides", ".composer");
  await page.ask("EVERYTHING please");
  await page.see("End of the answer.");
  await page.see("Source not found", ".answer");
  // A source with two pages that was written as a link can be opened too.
  await page.see("More in the full quote", ".answer");
  await page.click("quote.pdf, p. 1", ".answer");
  await page.click("quote.pdf, p. 2", ".answer");
  await page.until(`document.querySelector("${PREVIEW} canvas")?.width > 0`, "The PDF preview stays empty.");
  for (const name of ["revenue.xlsx", "strategy.pptx", "policy.docx"]) {
    await page.click(name, ".question");
    await page.see(name, PREVIEW);
    await page.until(`document.querySelector("${PREVIEW} canvas")?.width > 0`, `The preview of ${name} stays empty.`);
    await page.gone("The original cannot be shown", PREVIEW);
  }
  await page.click("diagram.png", ".question");
  await page.until(`document.querySelector("${PREVIEW} .picture")?.naturalWidth > 0`, "The image is missing.");
  await page.press("Escape");
  await page.until(`document.querySelector("${PREVIEW}").hidden`, "Escape does not close the preview.");
});

test("an unreadable file blocks sending until it is removed", options, async () => {
  await page.choose("Attach file", "../../web/dates.ts", "../../node_modules/pdfjs-dist/wasm/openjpeg.wasm");
  await page.type("Question", "What does it say?");
  await page.see("Remove the files marked in red");
  assert.equal(await page.run(`document.querySelector("[aria-label=Send]").disabled`), true);
  await page.click("Remove openjpeg.wasm");
  await page.click("Send");
  await page.see(ANSWER);
  assert.match(page.problems.splice(0).join(), /^[^,]+415[^,]+\/api\/files$/);
});

test("view and download created documents and tables", options, async () => {
  // Intercepts downloads and the clipboard so that nothing ends up on the computer.
  await page.run(`window.saved = []; HTMLAnchorElement.prototype.click = function () { saved.push(this.download); };
    navigator.clipboard.writeText = async (text) => void saved.push(text);`);
  await page.ask("EVERYTHING please");
  await page.see("End of the answer.");
  await page.click("Minutes", ".answer");
  await page.see("Everyone was there.", PREVIEW);
  const formats = `[...document.querySelectorAll("${PREVIEW} .download")].map((e) => e.innerText)`;
  const save = async () => {
    for (const format of await page.run(formats)) {
      const before = await page.run("saved.length");
      await page.click(format, PREVIEW);
      await page.until(`saved.length > ${before}`, `${format} cannot be downloaded.`);
    }
  };
  await save();
  await page.click("Costs", ".answer");
  await page.see("Electricity", PREVIEW);
  await save();
  await page.click("Copy code");
  await page.until(`saved.at(-1) === "const sum = 1 + 2;"`, "The code was not copied.");
  assert.deepEqual((await page.run("saved")).slice(0, -1).map((name: string) => name.split(".").at(-1)).sort(), ["csv", "docx", "pdf", "xlsx"]);
});

test("create a project, set it up and ask in it", options, async () => {
  await page.click("New project");
  await page.type("Project name", "Trade fair");
  await page.press("Enter");
  await page.type("Instructions for this project", "Answer like a pirate.");
  await page.see("Saved");
  await page.choose("Add file", "quote.pdf");
  await page.see("2 pages", ".project");
  await page.ask("What does it cost?");
  await page.see(ANSWER);
  assert.match(JSON.stringify(sent.model.at(-1).messages), /pirate.*2026-0417/);
  await clickInRow("Trade fair", "Delete");
  await page.click("Delete", LIST);
  await page.gone("Trade fair");
});

test("assistant and web search", options, async () => {
  await page.click(await page.until(`document.querySelector(".assistants button")?.innerText.trim()`, "The assistants are missing."));
  await page.until(`location.hash.startsWith("#assistant/")`, "The assistant does not open.");
  await page.click("New chat");
  sent.web.length = 0;
  await page.click("Search the web");
  await page.see("Files and company knowledge do not.");
  await page.ask("How tall is the Eiffel Tower?");
  await page.see("Searched the web", ".answer");
  assert.deepEqual(sent.web, ["How tall is the Eiffel Tower?"]);
});

test("a clear message when the model fails", options, async () => {
  await page.ask("TOO LONG");
  await page.click("Try again");
  await page.see("Try again");
  // The browser and assistant-ui log the rejected request themselves.
  const rest = page.problems.splice(0).filter((problem) => !/\/api\/chat|Message reload failed/.test(problem));
  assert.deepEqual(rest, []);
});

/** Runs in the page: what sticks out of the window, and which buttons are too small or have no name? */
const LAYOUT = `(() => {
  const found = [];
  if (document.documentElement.scrollWidth > innerWidth) found.push("Page is too wide: " + document.documentElement.scrollWidth);
  for (const e of document.querySelectorAll("button, a, textarea, input")) {
    if (!e.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || e.type === "file") continue;
    const name = (e.ariaLabel || e.innerText || e.placeholder || "").trim().slice(0, 40);
    const r = e.getBoundingClientRect();
    if (!name) found.push("Without a name: " + e.outerHTML.slice(0, 80));
    if (r.left < -1 || r.right > innerWidth + 1) found.push("Sticks out: " + name);
    if (r.height < 20) found.push("Too small: " + name + " " + r.height);
  }
  return found;
})()`;

test("everything fits the window, from phone to PC", options, async () => {
  const check = async (where: string) => assert.deepEqual(await page.run(LAYOUT), [], where);
  await page.choose("Attach file", "quote.pdf");
  await page.see("2 pages", ".composer");
  await page.ask("EVERYTHING please, also " + "AVeryLongWordThatCannotBeBrokenAnywhereAtAllInTheLine".repeat(4));
  await answers(1);
  const chat = await page.run("location.hash");

  for (const [width, height] of [[1440, 900], [1100, 700], [768, 1024], [360, 740]] as const) {
    await page.open(width, height);
    await page.until(`document.querySelectorAll(".assistants button").length`, "The assistants are missing.");
    await check(`Start page ${width}`);
    await page.open(width, height, "/" + chat);
    await answers(1);
    await check(`Chat ${width}`);
    await page.click("quote.pdf", ".question");
    await page.until(`document.querySelector("${PREVIEW} canvas")?.width > 0`, "The preview stays empty.");
    await check(`Preview ${width}`);
    await page.click("Close preview");
    if (width <= 800) await page.click("Chats");
    await page.see("Today", LIST);
    await check(`Chat list ${width}`);
  }
});
