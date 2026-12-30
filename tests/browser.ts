import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// Uses the interface like a person: with a real mouse and keyboard, in an invisible Chrome or Edge.
// It runs with an empty profile of its own and has nothing to do with the browser on the computer.

const paths = [
  process.env.BROWSER,
  ...[process.env.ProgramFiles, process.env["ProgramFiles(x86)"]].flatMap((dir) => [`${dir}/Google/Chrome/Application/chrome.exe`, `${dir}/Microsoft/Edge/Application/msedge.exe`]),
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
];
export const browserPath = paths.find((path) => path && existsSync(path));

/** Runs in the page: finds visible controls by label or text. */
const FIND = `(name, area) => [...document.querySelectorAll((area ?? "") + " :is(button, a, input, textarea, label, summary)")].filter((e) =>
  e.checkVisibility() && [e.ariaLabel, e.innerText?.trim(), e.querySelector("strong")?.innerText].includes(name)).at(-1)`;

export async function openBrowser(url: string) {
  const profile = await mkdtemp(join(tmpdir(), "own-gpt-browser-"));
  const browser = spawn(browserPath!, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--disable-background-networking", "about:blank"]);
  const debugUrl = await new Promise<string>((done, fail) => {
    let log = "";
    browser.stderr.on("data", (part) => {
      const [, host] = (log += part).match(/ws:\/\/([^/]+)\S*\s/) ?? [];
      if (host) done(`http://${host}`);
    });
    browser.once("error", fail);
    browser.once("exit", () => fail(new Error(`Browser does not start:\n${log}`)));
  });
  const [page]: any = (await (await fetch(`${debugUrl}/json`)).json() as any[]).filter((target) => target.type === "page");
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((done) => socket.addEventListener("open", done, { once: true }));

  let count = 0;
  const waiting = new Map<number, (message: any) => void>();
  /** Errors in the page and requests to other servers. Neither may ever happen. */
  const problems: string[] = [];
  let chosen: string[] = [];
  socket.addEventListener("message", ({ data }) => {
    const { id, method, params, ...rest } = JSON.parse(data);
    if (id) return waiting.get(id)?.(rest);
    if (method === "Runtime.exceptionThrown") problems.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text);
    if (method === "Runtime.consoleAPICalled" && params.type === "error") problems.push(params.args.map((arg: any) => arg.value ?? arg.description).join(" "));
    if (method === "Log.entryAdded" && params.entry.level === "error") problems.push(`${params.entry.text} ${params.entry.url ?? ""}`);
    if (method === "Network.requestWillBeSent" && !params.request.url.startsWith(url) && !/^(blob|data):/.test(params.request.url)) problems.push(`Other address: ${params.request.url}`);
    if (method === "Page.fileChooserOpened") void send("DOM.setFileInputFiles", { files: chosen, backendNodeId: params.backendNodeId });
  });
  const send = (method: string, params = {}) =>
    new Promise<any>((done, fail) => {
      const id = ++count;
      waiting.set(id, ({ result, error }) => (waiting.delete(id), error ? fail(new Error(`${method}: ${error.message}`)) : done(result)));
      socket.send(JSON.stringify({ id, method, params }));
    });

  const run = async (code: string) => {
    const { result, exceptionDetails } = await send("Runtime.evaluate", { expression: code, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  /** Waits until the expression returns something in the page. */
  const until = async (code: string, what: string) => {
    for (const end = Date.now() + 8000; Date.now() < end; await new Promise((done) => setTimeout(done, 40))) {
      const value = await run(code);
      if (value) return value;
    }
    throw new Error(`${what}\nVisible was:\n${await run("document.body.innerText")}`);
  };
  const press = async (key: string) => {
    const code = { Enter: 13, Escape: 27 }[key];
    const text = key === "Enter" ? "\r" : undefined;
    await send("Input.dispatchKeyEvent", { type: "keyDown", key, windowsVirtualKeyCode: code, text });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key, windowsVirtualKeyCode: code });
  };
  /** Moves the mouse to an element. If it is covered or disabled, this fails as it would for a person. */
  const hover = async (name: string, area?: string) => {
    const [x, y] = await until(
      `(async () => {
        const e = (${FIND})(${JSON.stringify(name)}, ${JSON.stringify(area)});
        if (!e || e.disabled) return;
        e.scrollIntoView({ block: "nearest" });
        const place = () => { const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; };
        const before = place();
        await new Promise((done) => setTimeout(done, 60));
        const now = place();
        return String(before) === String(now) && e.contains(document.elementFromPoint(...now)) && now;
      })()`,
      `"${name}" cannot be reached.`,
    );
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    return { x, y };
  };
  const click = async (name: string, area?: string) => {
    const place = await hover(name, area);
    for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, ...place, button: "left", clickCount: 1 });
  };

  await Promise.all(["Runtime.enable", "Log.enable", "Network.enable", "Page.enable"].map((method) => send(method)));
  await send("Page.setInterceptFileChooserDialog", { enabled: true });
  await send("Emulation.setFocusEmulationEnabled", { enabled: true });

  const app = {
    problems,
    run,
    until,
    press,
    hover,
    click,
    /** Opens the page again, in the given window size. The path points to a specific chat. */
    async open(width = 1440, height = 900, path = "") {
      await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 600 });
      await send("Page.navigate", { url: "about:blank" });
      await send("Page.navigate", { url: url + path });
      await until(`!!document.querySelector("[aria-label=Question]")`, "The page does not load.");
    },
    async type(name: string, text: string, area?: string) {
      // While the page is loading, a field can still move away under the mouse. Then click again.
      await click(name, area);
      if (!(await run("!!document.activeElement.select"))) await click(name, area);
      await run("document.activeElement.select()");
      await send("Input.insertText", { text });
    },
    async ask(question: string) {
      await app.type("Question", question);
      await click("Send");
    },
    see: (text: string, area = "body") => until(`document.querySelector(${JSON.stringify(area)})?.innerText.includes(${JSON.stringify(text)})`, `"${text}" is not visible.`),
    gone: (text: string, area = "body") => until(`!document.querySelector(${JSON.stringify(area)})?.innerText.includes(${JSON.stringify(text)})`, `"${text}" is still visible.`),
    /** Chooses files the way the file dialog would. */
    async choose(button: string, ...files: string[]) {
      chosen = files.map((file) => resolve("tests/files", file));
      await click(button);
    },
    /** For a look by hand. */
    async screenshot(path: string) {
      await writeFile(path, Buffer.from((await send("Page.captureScreenshot")).data, "base64"));
    },
    async close() {
      const exit = new Promise((done) => browser.once("exit", done));
      await send("Browser.close").catch(() => {});
      await exit;
      await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    },
  };
  return app;
}
