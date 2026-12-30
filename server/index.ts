import { local, installedModels } from "./local.ts";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { csrf } from "hono/csrf";
import { secureHeaders } from "hono/secure-headers";
import { assistants } from "./assistants.ts";
import { chat } from "./chat.ts";
import { chats } from "./chats.ts";
import { connections, defaultModel, isLocked, listConnections, models } from "./connections.ts";
import { readFile } from "./files.ts";
import { knowledge } from "./knowledge.ts";
import { projects } from "./projects.ts";
import { hasWeb } from "./web.ts";

const app = new Hono();
process.once("SIGINT", () => process.exit(130));
process.once("SIGTERM", () => process.exit(143));

// The browser may only connect to our server and nothing else.
app.use(
  secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      // The browser unpacks PDF images with WebAssembly. Images and fonts are embedded in the documents themselves.
      scriptSrc: ["'self'", "'wasm-unsafe-eval'"],
      imgSrc: ["'self'", "data:", "blob:"],
      fontSrc: ["'self'", "data:", "blob:"],
      frameAncestors: ["'self'"],
    },
  }),
);

// Other websites must not send anything to our server in the user's name.
app.use(csrf());

// The interface checks this first, see MAX_MEGABYTES in web/files.ts. This leaves some room for the envelope.
const MAX_MEGABYTES = 52;
app.use(
  bodyLimit({
    maxSize: MAX_MEGABYTES * 1024 * 1024,
    onError: (c) => c.text("Too large. The limit is 50 MB.", 413),
  }),
);

// Chats and files should leave no copy in the browser cache.
app.use("/api/*", async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
});

if (isLocked) for (const path of ["/api/local/*", "/api/connections/*"]) app.use(path, async (c) => c.text("Your company has chosen the model for this chat.", 403));
app.route("/api/local", local);
app.route("/api/models", models);
app.route("/api/connections", connections);
app.post("/api/chat", chat);
app.post("/api/files", readFile);
app.route("/api/chats", chats);
app.route("/api/projects", projects);
app.route("/api/assistants", assistants);
app.route("/api/knowledge", knowledge);
app.get("/api/info", (c) =>
  c.json({
    web: hasWeb,
    company: process.env.COMPANY_NAME ?? "",
    modelNote: process.env.MODEL_NOTE ?? "",
    locked: isLocked,
    installed: installedModels().map(({ id }) => id),
    singleFile: process.env.LOCAL_GGUF_ACTIVE === "true",
    model: defaultModel,
    connections: listConnections(),
  }),
);

// Fonts and image formats that PDF.js loads only when needed.
app.get("/pdfjs/:folder{cmaps|standard_fonts|wasm|iccs}/:file", serveStatic({
  root: "./node_modules/pdfjs-dist",
  rewriteRequestPath: (path) => path.replace("/pdfjs", ""),
}));

// Serves the built interface.
app.use("*", serveStatic({ root: "./dist" }));

// 127.0.0.1 means: reachable from this computer only.
serve({ fetch: app.fetch, hostname: "127.0.0.1", port: Number(process.env.PORT ?? 3000) }, ({ port }) => {
  console.log(`Server running at http://127.0.0.1:${port}`);
});
