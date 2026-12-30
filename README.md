# I built my own Enterprise GPT

**A chat assistant for companies that runs entirely on your own hardware:
local models, company documents with clickable sources, and no cloud.**

![A question about an error code is answered from the service manual, the source opens at the right page, then a price list becomes an Excel file](docs/images/demo.gif)

<sub>Real model, real time, on one desktop PC with an RTX 2080 (8 GB). The company
and its documents are invented. [Watch as video](docs/demo.mp4), or see the
[34-second film](docs/film.mp4) (with sound, app footage sped up). Both were recorded with the first version,
the pictures below show the current one.</sub>

**Why it's interesting**

- **Answers you can check.** The model names file and page. One click opens the
  original at that page, slide or sheet. Word files have no fixed pages, so there it opens the file. Sources that don't
  exist are marked as such.
- **Private by construction.** The browser may only talk to its own server, enforced
  by a strict Content Security Policy. The company picks the model and can lock it, so nobody
  can send documents to a cloud provider by accident. Originals are stored encrypted, each with its
  own key, and the key disappears with the chat.
- **Measured, not claimed.** 54 automated tests cover server and interface, 16 of them in a
  real browser. Answer quality is measured separately, including
  [what goes wrong](#measurements).
- **Small enough to read.** One Node process, SQLite, no vector database, no
  container, no agent framework.

The interface is in English. The model answers in the language of the question.

## What it does

| | |
|---|---|
| **Chat** | Streaming answers, stop, edit, regenerate, versions, search, chats grouped by day |
| **Files** | PDF, Word, Excel, PowerPoint, images, scans and text files up to 50 MB, recognized by content rather than file extension |
| **Company knowledge** | Point it at a folder. The model decides when to search, by meaning and by words. Each search step opens and shows the files it found |
| **Create files** | Documents as Word or PDF, tables as Excel or CSV with real sum formulas |
| **Projects** | Chats, files and instructions for one topic |
| **Assistants** | Ready-made helpers for common tasks. Each one is a text file |
| **Models** | One locked model for everyone, or a free choice: LM Studio, Ollama, your own server or a cloud provider, switchable in the middle of a chat |
| **Web search** | Optional and off by default, through your own SearXNG. Only typed questions can become search terms, never file contents |

<p>
<img src="docs/images/source.png" width="72%" alt="An answer about hotel costs next to the opened travel policy">
<img src="docs/images/mobile.png" width="22%" alt="The same chat on a phone-sized screen">
</p>

## Start

You need [Node.js 24](https://nodejs.org) and [LM Studio](https://lmstudio.ai). Download these
two models in LM Studio: `ministral-3-3b-instruct-2512` for answers and
`text-embedding-bge-m3` for search. Then:

```
npm install
npm start
```

`npm start` builds the interface, starts LM Studio's server, loads both models and serves the
app on <http://127.0.0.1:3000>. On the first run it creates a `.env` file that points
to the example company. Change the company name, model and document folder there;
every setting is explained in [.env.example](.env.example).

Any server with an OpenAI-compatible API works in place of LM Studio. Developed and tested on
Windows 11 only.

### Other models

The example company runs with `MODEL_LOCKED=true`: no model menu, and the server rejects any other
model. Set it to `false` in `.env` and a model menu appears at the top:

- **Connections** adds model servers and cloud providers with an OpenAI-compatible API.
  With a cloud model, messages and files go to that provider. The line below the question shows where.
- **On this device** downloads a small Qwen3 model from Hugging Face, checks it and runs it with
  llama.cpp, without LM Studio. It uses the llama.cpp of an installed Ollama if there is one. Otherwise it
  downloads the official build, which Windows may block because it is not signed.

To open a single model file, run `npm start -- path/to/model.gguf`. This needs `llama-server` on the
PATH or in `LLAMA_SERVER`.

## How it works

```mermaid
flowchart LR
  B[Browser<br>React] -->|only connection allowed| S[Server<br>Node, Hono]
  S --> D[(SQLite<br>chats, search index, keys)]
  S --> O[Encrypted originals]
  S --> M[Model chosen by the company<br>LM Studio by default]
  S --> K[Company folder<br>read only]
  S -.->|only if switched on| W[SearXNG]
```

A question goes to the model together with one search tool. If the model asks for
company knowledge, the server searches by meaning and by words, returns the matching passages
with their file and page, and lets the model answer. Search terms are combined with the
original wording of the question, because the model's own terms alone found the right passage
only about half the time.

Some decisions that shaped it, all 37 are in the [decision log](DECISIONS.md):

- **The user picks the file format, not the model.** The small model kept choosing PDF
  when asked for Word. Now it writes the content, and buttons offer the formats.
- **Excel does the sums.** The model added wrongly, so it only names the column and
  the app inserts a formula.
- **Web search and company knowledge never mix** in one answer, so it stays clear where
  a statement comes from.
- **The lock is enforced by the server.** Hiding the model menu alone would protect nothing.
- **Nothing is cut silently.** If files don't fit into the model, the app says so before
  sending.

## Measurements

`npm test` runs the real server against a simulated model, and clicks through the
interface in an invisible Chrome at four window sizes. After each interface test it checks that there
were no errors and no request to any other host.

`npm run quality` asks the real model 16 questions about the example documents, three
times each:

| Ministral 3 3B, 30 December 2026 | Result |
|---|---|
| Key fact correct | 45 of 48 answers |
| Correct source file named | 39 of 42 answers |
| Said "not in the documents" when it wasn't | 6 of 6 answers |

All three wrong answers were to the same question: *Can I work from Spain for three weeks?*
The rule allows 20 working days a year within the EU. So the answer is yes, but the model
found the right document and still said no, twice because it placed Spain outside the EU. My first
check counted such answers as correct because the number 20 appeared in them. Reading them
revealed it.

This is a small test on short, invented documents, written for this project.

The check looks for the key fact, so an answer can pass and still contain a wrong side
remark. In the run on 27 December, two answers about flying to a customer assumed a trip outside the EU
that nobody had mentioned. This is a 3-billion-parameter model.

The measurement also catches what the tests miss. A shortened instruction to the model passed all
automated tests, but only 40 of 48 answers were still correct. The rule for naming sources was missing.
With it back, the result is level with the first version, which got 46 of 48 on the same day.

## Known limits

- **The model makes mistakes.** It misreads some rules and sometimes gets a number wrong. Asked for a table
  by article number alone, it invented prices instead of looking them up. For real work,
  use a larger model; that is a change of settings, not of code.
- **8 GB of graphics memory is tight.** Both models with the full context fill it completely. If other
  programs use the graphics card too, answers can take noticeably longer. A smaller `MODEL_CONTEXT` helps.
- **There is no login yet.** Everyone who can open the page sees every chat, so the
  server only listens on the local machine.
- **Chat texts and provider keys are not encrypted**, only the original files are. Someone with full access to the server can
  read everything.
- **Sources are checked for existence, not for truth.** The model sometimes names a page that
  doesn't exist, which the app marks as "Source not found". The click is there so that you can
  compare.
- Scans work in chats, but not in the company folder. HEIC photos, old Office formats (.doc, .xls,
  .ppt), RTF and password-protected files are rejected with an explanation.
- Cloud providers are tested against a simulated server, not with real accounts.
- Not tested on a real phone, with several users at once, or with a real company's documents.

## How it was built

I set the direction and made the decisions, Claude Code wrote the code. Every step
started with the options and their drawbacks, which is why the decision log exists.

[MIT License](LICENSE)
