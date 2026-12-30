import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { browserPath, openBrowser } from "./browser.ts";
import { sent, start, startProvider } from "./start.ts";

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
  await answers(1);
  assert.match(sent.model.at(-1).messages[0].content, /In attached files/);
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
  await answers(1);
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
  await answers(1);
});

test("steps, thoughts and the model stay visible after reloading", options, async () => {
  await page.open();
  await page.click("How tall is the Eiffel Tower?", LIST);
  await page.click("Searched the web: How tall is the Eiffel Tower? (1 page)", ".answer");
  await page.see("First page", ".answer");
  await page.ask("PONDER");
  await page.see("It is a spider.");
  await page.see("test", ".answer .model");
  await page.open();
  await page.click("How tall is the Eiffel Tower?", LIST);
  await page.see("It is a spider.");
  assert.equal(await page.run("document.body.innerText.includes('count the legs')"), false);
  await page.click("Thoughts", ".answer");
  await page.see("First I count the legs.");
  // The model does not get its earlier thoughts again.
  await page.ask("And how many eyes?");
  await answers(3);
  assert.doesNotMatch(JSON.stringify(sent.model.at(-1).messages), /count the legs/);
});

test("a chat from an earlier version opens with its files and searches", options, async () => {
  const { id } = await (await app.call("POST", "/api/chats", {})).json();
  const text = 'Here it is.\n\n<search words="rent">[]</search>\n\n<document title="Old letter">\nDear landlord\n</document>';
  await app.call("POST", `/api/chats/${id}/messages`, { id: "q", parent: null, role: "user", text: "Write a letter", state: "complete", files: [] });
  await app.call("POST", `/api/chats/${id}/messages`, { id: "a", parent: "q", role: "assistant", text, state: "complete", files: [] });
  await page.open(1440, 900, `#${id}`);
  await page.see("Searched company knowledge: rent (nothing found)", ".answer");
  await page.click("Old letter", ".answer");
  await page.see("Dear landlord", PREVIEW);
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
    const name = (e.ariaLabel || e.innerText || e.labels?.[0]?.innerText || e.placeholder || "").trim().slice(0, 40);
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

test("switch models mid-chat and enter an unlisted ID", options, async () => {
  await page.ask("First question");
  await answers(1);
  assert.equal(sent.model.at(-1).model, "test");
  await page.click("Choose model");
  await page.click("second-model", ".models");
  await page.ask("Second question");
  await answers(2);
  assert.equal(sent.model.at(-1).model, "second-model");
  assert.match(JSON.stringify(sent.model.at(-1).messages), /First question/);
  await page.click("Choose model");
  await page.type("Model ID", "custom:7b");
  await page.click("Use “custom:7b”");
  await page.ask("Third question");
  await answers(3);
  assert.equal(sent.model.at(-1).model, "custom:7b");
});

test("first run without a default model or sample content", options, async () => {
  const clean = await start({ MODEL_NAME: "", MODEL_CONTEXT: "2048", KNOWLEDGE_DIR: "", ASSISTANTS_DIR: "" });
  try {
    const fresh = await openBrowser(clean.url);
    try {
      await fresh.open(360, 740);
      await fresh.see("Start with a local model");
      await fresh.see("Recommended");
      assert.deepEqual(await fresh.run(LAYOUT), []);
      await fresh.click("Close model picker");
      await fresh.type("Question", "Keep this draft");
      assert.ok(await fresh.run('document.querySelector("[aria-label=Send]").disabled'));
      await fresh.click("Choose model");
      await fresh.click("Connections");
      await fresh.see("second-model", ".models");
      assert.deepEqual(await fresh.run(LAYOUT), []);
      await fresh.click("second-model", ".models");
      await fresh.click("Send");
      await fresh.see(ANSWER);
      assert.equal(sent.model.at(-1).model, "second-model");
      assert.doesNotMatch(JSON.stringify(sent.model.at(-1)), /search_company_knowledge|Halmberg/);
      assert.deepEqual(fresh.problems, []);
    } finally {
      await fresh.close();
    }
  } finally {
    await clean.stop();
  }
});

test("a company with a locked model shows its name and no model menu", options, async () => {
  const locked = await start({ COMPANY_NAME: "Halmberg Solar", MODEL_NOTE: "Runs on this computer", MODEL_LOCKED: "true" });
  const fresh = await openBrowser(locked.url);
  try {
    await fresh.open(360, 740);
    await fresh.see("Halmberg Solar", "header");
    await fresh.see("Runs on this computer");
    await fresh.gone("Choose model");
    assert.deepEqual(await fresh.run(LAYOUT), []);
    await fresh.ask("Hello");
    await fresh.see("This is the answer.");
    assert.deepEqual(fresh.problems, []);
  } finally {
    await fresh.close();
    await locked.stop();
  }
});

test("connect a provider, chat with it, reload and remove it", options, async () => {
  const provider = await startProvider();
  const clean = await start({ MODEL_URL: "", MODEL_NAME: "", MODEL_IMAGES: "", KNOWLEDGE_DIR: "", ASSISTANTS_DIR: "" });
  const fresh = await openBrowser(clean.url);
  try {
    await fresh.open(360, 740);
    await fresh.click("Connections");
    await fresh.see("Use models from another program");
    assert.deepEqual(await fresh.run(LAYOUT), []);
    await fresh.type("Server address", provider.url + "/v1", ".models");
    await fresh.type("API key (if needed)", "secret-key", ".models");
    await fresh.click("Connect");
    await fresh.click("text-only", ".models");
    // A model that cannot see says so before the question is sent, and the question still works.
    await fresh.choose("Attach file", "diagram.png");
    await fresh.see("This model cannot see images", ".composer");
    await fresh.ask("What is this?");
    await fresh.see("Answer from text-only.");
    assert.match(JSON.stringify(provider.received.at(-1)!.body.messages), /cannot see the images/);
    assert.doesNotMatch(JSON.stringify(provider.received.at(-1)!.body.messages), /image_url/);
    await fresh.open(1440, 900);
    await fresh.see("text-only", "header");
    await fresh.click("What is this?", LIST);
    // A better model gets to see the same image without uploading it again.
    await fresh.click("Choose model");
    await fresh.click("big", ".models");
    await fresh.ask("And now?");
    await fresh.see("Answer from big.");
    assert.match(JSON.stringify(provider.received.at(-1)!.body.messages), /image_url/);
    await fresh.click("Choose model");
    await fresh.click("Remove LM Studio");
    await fresh.click("Remove connection");
    await fresh.see("Use models from another program");
    // The removed model is no longer chosen.
    await fresh.gone("big", "header");
    assert.deepEqual(fresh.problems, []);
  } finally {
    await fresh.close();
    await clean.stop();
    provider.close();
  }
});
