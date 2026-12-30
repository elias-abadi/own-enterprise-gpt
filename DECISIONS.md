# Decisions

The product: an AI assistant that any company can set up without consultants.
Employees see a chat like the ones they know from ChatGPT or Claude.

## How we work

1. Before each step, Claude names the options, including the technical ones, with drawbacks and a recommendation.
2. We discuss them. The human decides. Only then is code written.
3. There is only ever one feature at a time. The next one starts when the current one is really good.
4. If there is a simpler way, we take it.
5. The human understands every part. Anything unclear is explained or simplified.

Three questions before every feature: What is it needed for? Is there a simpler way? What happens if we leave it out?

## What we measure every feature against

The benchmark is ChatGPT, Claude and Copilot:

1. Every action shows an immediate reaction.
2. The user stays in control: stop works at once.
3. Input is never lost, not even when something fails.
4. Errors are explained in plain language and say what to do.
5. An incomplete answer never looks like a finished one.
6. Everything also works with the keyboard alone.

## Decided

### 1. The chat runs in the browser (24 Dec 2026)
- **Why:** Companies know this from their current assistants, and users have nothing to install.
- **Alternative:** an app on every laptop.
- **Drawback:** One computer has to serve the chat.
- **Revisit when:** models run well enough on ordinary laptops.

### 2. We start with something tangible (24 Dec 2026)
- **Why:** The next decisions are easier to make with a real interface at hand.
- **Not for now:** several users, company servers, installers.
- **Revisit when:** the first feature is really good.

### 3. A small server of our own sits between browser and model (24 Dec 2026)
- **Why:** Permissions and API keys need a place that users cannot bypass. Models can be replaced without changing the chat.
- **Alternative:** The browser asks the model directly. That would be simpler, but not secure.
- **Drawback:** A second part that has to run.

### 4. LM Studio runs the model during development (24 Dec 2026)
- **Why:** It is already set up on the PC.
- **Alternatives:** llama.cpp, Ollama, vLLM.
- **Drawback:** Customers should not have to install a second program.
- **Revisit when:** we install the product on someone else's computer for the first time.

### 5. Use ready-made parts where good ones exist (24 Dec 2026)
- **Why:** Our effort belongs in what makes us different.
- **Drawback:** We depend on other people's software. Before using a part, we check its license, how well it is maintained and whether it can be replaced.

### 6. Our core: a finished enterprise GPT that any company can offer its employees (24 Dec 2026)
- **Employees** use our interface just like ChatGPT. They configure nothing.
- **The company** decides what runs behind it: local models or APIs, whatever is compliant for them.
- **Focus:** especially interesting for companies in Germany and the EU, because of the rules there.
- **Why:** Today, companies need consultants and their own IT staff for this.
- **Alternative:** access control as the core. Rejected: access and audit are requirements, not the idea.
- **Drawback:** Simplicity is easier to copy than technology. We have to be noticeably better at it.

### 7. Our own interface with React, assistant-ui and shadcn/ui (24 Dec 2026)
- **Why:** The difficult chat behavior (streaming, stop, scrolling along) is already solved there.
- **Rule:** We adopt behavior, not looks. The product must not feel assembled from a kit. From assistant-ui we use the unstyled primitives.
- **Checked:** Both are MIT licensed and actively maintained.
- **Alternative:** Adapt a finished chat application, or write everything ourselves.
- **Drawback:** More third-party code. assistant-ui brings the package `assistant-cloud` along. Before first use we check that no data leaves the building.

### 8. TypeScript for interface and server (24 Dec 2026)
- **Why:** One language and one environment for everything.
- **Alternative:** Python for the server.
- **Drawback:** Python has more ready-made tools for documents.
- **Revisit when:** we read documents. A small Python part could be added for that.

### 9. Interface and server separated, with Vite and Hono (24 Dec 2026)
- **Why:** API keys and rules must never end up in the browser. The folders `web/` and `server/` make the boundary visible.
- **Alternative:** Next.js, which combines both in one large framework.
- **Drawback:** We connect the two parts ourselves.
- **In production:** Only one program runs. The server also delivers the built interface.

### 10. Answers arrive as a running stream of text (24 Dec 2026)
- **Why:** The user sees at once that something is happening and can stop at any time.
- **Alternatives:** everything at once, or WebSocket.
- **Revisit when:** sources are added. Then the stream has to tell text and sources apart.

### 11. The `openai` package talks to the model (24 Dec 2026)
- **Why:** LM Studio, llama.cpp and many APIs speak the same language. Model and address are set in `.env`.
- **Alternative:** parse the pieces of the answer ourselves.
- **Drawback:** Providers with a language of their own will need an adaptation later.

### 12. Look: draft 1, "Conversation" (24 Dec 2026)
- **Why:** It has to feel familiar at once, and we like it simple. Your own messages are in a bubble on the right, answers on the left without a frame. Black, white and gray.
- **Alternatives:** Answers as a sheet of paper, or the question as a heading. With long pasted texts, question and answer blur together there.
- **Drawback:** Hardly any character of its own. That comes from details such as the line that says where the answer is created.

### 13. Our own CSS in one file, shadcn/ui only later (24 Dec 2026)
- **Why:** One small file that can be read in full is enough for this interface. Behavior comes from assistant-ui, the look from us.
- **Alternative:** Add shadcn/ui with Tailwind right away.
- **Drawback:** We would have to build menus and dialogs ourselves.
- **Revisit when:** the first menu or dialog is needed.

### 14. The browser only connects to our server (24 Dec 2026)
- **Why:** Chat texts must not leave unnoticed, not even through third-party packages. The server forbids it to the browser (Content Security Policy). We serve fonts and icons ourselves.
- **Checked:** While chatting, the browser only loaded from our server. A deliberate request to the outside was blocked. This also covers `assistant-cloud`.
- **Drawback:** Images from the internet do not appear in answers.
- **Does not apply to:** links someone clicks, and the path from the server to the model. The company decides about that one.

### 15. Answers appear at a calm pace (24 Dec 2026)
- **Why:** The model writes faster than people read. We collect the text and softly fade in whole words in small groups, as people know it from ChatGPT, Claude and Gemini.
- **Alternatives:** assistant-ui's typing effect, which keeps writing after stop. Or visible thinking, which needs a model that really thinks.
- **Drawback:** A long answer is fully visible a little later.
- **To adjust:** the numbers in `web/askModel.ts` and the fade time in `web/style.css`.

### 16. Chats are stored in an SQLite file on our server (24 Dec 2026)
- **Why:** The chats stay in the company, and nobody has to run another program. SQLite comes with Node.
- **How others do it:** Microsoft 365 Copilot stores chats in the user's Exchange mailbox, ChatGPT Enterprise on OpenAI's servers. Open WebUI also uses SQLite and recommends PostgreSQL when several servers run.
- **Alternatives:** store them in the browser, or use PostgreSQL right away.
- **Drawback:** The texts are unencrypted in the file `data/chats.db`. Whoever gets the file can read them.
- **Revisit when:** several servers should run at the same time.

### 17. How the chat list behaves (24 Dec 2026)
- **Deleted means deleted:** The text is also overwritten in the file. A backup may still contain it.
- **Title:** the beginning of the first question. Alternative: let the model invent one, which costs computing time and does not always work with small models.
- **Switching:** A running answer keeps writing in the background.
- **Drawback:** Closing the page during an answer loses that answer. The question stays and can be asked again.
- **Prepared:** Every chat has an owner. Until there is a login, it is always the same one.

### 18. Files in chat: ready-made readers, only the text is kept (24 Dec 2026)
- **What works:** PDF, Word and text files up to 25 MB. The model gets the whole text, also for follow-up questions.
- **Parts:** LiteParse reads PDF, Xberg reads Word. Both are open source (Apache 2.0 and MIT) and run inside our server, without a cloud and without another program.
- **Why these:** Compared on the same documents, LiteParse was the only one to recognize both tables in the PDF correctly. Xberg kept tables and footnotes in Word intact, the smaller package mammoth broke the table apart.
- **Not compared:** Docling is said to be very accurate with tables but needs Python as a second service. Windows blocks its program on this PC, so a test was not possible.
- **WebAssembly instead of native code:** It runs sandboxed and the same on every system. Windows blocks the faster variant here too. Cost: around 70 MB of packages, 46 pages take about 3 seconds.
- **Stored:** name and text, together with the chat. Since decision 23 also the original.
- **Too long:** We never cut silently. Before sending, the app shows how much fits. The length is an estimate; if it is off, the model refuses, and that is explained too.
- **Limit today:** With 32,768 tokens, about 30 pages of dense text. More does not reliably fit on this graphics card.
- **Drawback:** Scanned pages are not readable. The file says so, and the model is told as well.
- **Revisit when:** scans or Excel are needed, or many people upload large files at the same time.

### 19. Text flow: calm, without jumps, without raw symbols (24 Dec 2026)
- **Pace:** One or two words every 60 milliseconds, softly faded in. Replaces the coarser pace of decision 15.
- **The question stays at the top:** A new question moves up and the answer grows below it. The text stands still while you read, as in ChatGPT and Claude.
- **Part:** `remend` by Vercel (Apache 2.0, no further packages) closes open marks such as asterisks. Tables appear row by row.
- **Measured:** Before, raw symbols were visible in 17 of 83 steps, afterwards in none.
- **Transitions:** Plain CSS. Anyone who turns off motion in the operating system sees none.
- **Alternative:** An animation library such as Motion. Unnecessary for these few transitions.
- **Drawback:** A long answer runs out of view at the bottom, you scroll yourself.
- **Revisit when:** users miss the automatic scrolling.

### 20. File preview and files made by the model (24 Dec 2026)
- **Preview:** Files open next to the chat, on phones on top of it. Uploaded files appear in the original (decision 23).
- **Creating:** The model has two tools, one for documents and one for tables. You watch it live and then download Word, PDF, Excel or CSV.
- **The user picks the format, not the model:** In tests, the small model named PDF instead of Word twice. This way that cannot happen.
- **Excel does the sums:** The model added wrongly in tests. It only names the column, we insert a real formula.
- **Storage:** The server translates the tool call into text. So streaming, storage and follow-up questions work as before.
- **Parts:** remark-docx, remark-pdf and write-excel-file (all MIT). They run in the browser and are only loaded on the first download. Font in the PDF: Noto Sans (free OFL license).
- **Alternative:** Pandoc supports more formats but is under the GPL. The big providers let the model run code; that can do more but needs a sandboxed environment.
- **Drawback:** One plain design without company templates. Uploaded Word files are not changed but written anew.
- **Revisit when:** company templates, PowerPoint or charts are needed.

### 21. Sources for files (24 Dec 2026)
- **How it works:** The model names file and page. A click opens the preview at that place.
- **What is checked:** whether file and page exist. If not, it says "Source not found".
- **What is not checked:** whether the statement is really on that page. That is why the click leads there, so you can look for yourself.
- **Drawback:** Word files have no fixed pages, so only the file opens.

### 22. Edit questions, regenerate, search chats (24 Dec 2026)
- **Versions:** An edited question or regenerated answer does not replace the old one. You move between them with arrows, as in ChatGPT and Claude. The database allowed this from the start, because every message knows its predecessor.
- **Search:** Covers titles, questions, answers and file names, not the content of uploaded files. All words must appear in the same message including the title.
- **Technology:** SQLite reads through all of the user's messages. Measured: 4 ms for 600 long messages. A search index would be faster but would keep a second copy of the texts that has to be cleaned up when deleting.
- **Revisit when:** the search takes noticeably long for real users.

### 23. Store and show original files (24 Dec 2026)
- **Decision:** The preview shows the original, as in ChatGPT and Claude, and it stays confidential.
- **Display:** Mozilla's PDF.js for PDF (Apache 2.0), for Word see decision 24. Both run in the browser, nothing leaves the company. Word looks very similar, but not identical in every detail.
- **When it is stored:** Only when the question is sent. Attaching a file and removing it again leaves nothing behind.
- **Where:** As a file next to the database. Inside the database, deleting 24 MB would have blocked the server for 30 seconds, now it takes 0.06.
- **Encrypted:** Every file has its own key, which is only in the database. The key disappears with the chat, and whatever is left on the disk is unreadable.
- **Sandboxed:** An uploaded file cannot start programs in our interface. The browser keeps no copy of chats and files in its cache.
- **What is still missing:** Someone with access to the server itself can read the database and keys together. Disk encryption and access rules help against that. Separate users only come with the login. Chat texts are not encrypted.
- **Revisit when:** retention periods or large amounts of storage become a topic.

### 24. Upload Excel and PowerPoint (24 Dec 2026)
- **Reading:** Xberg, the part used for Word, also reads Excel and PowerPoint. No new package on the server. The model also reads slide notes and hidden sheets, hidden sheets are marked.
- **Display:** @silurus/ooxml (MIT) shows Word, Excel and PowerPoint. It only draws pictures, so nothing in a file can be executed, and it connects to nothing.
- **Risk:** The project is young, comes from one person and is written with AI. Acceptable because it only displays and never changes anything. If it fails, the preview shows the text that was read.
- **Alternative:** One part per format. That would be three instead of one.
- **Sources:** Slide and sheet work like the page in a PDF. The finished source is now in the text for the model, plus a short reminder after the question. Measured with the small model: 11 of 32 correct before, 23 of 24 now.
- **Limit:** Large tables do not fit into the model, of 20,000 rows only 6 percent. The app says so before sending. The model reads charts only as numbers. Old formats (.doc, .xls, .ppt) are rejected with a note.
- **Revisit when:** people want to analyze large tables. Then the model has to have things calculated instead of reading everything.

### 25. Images and scanned pages (24 Dec 2026)
- **Decision:** The model sees images and scanned pages directly. There is no separate text recognition. A page as an image takes about 1,050 tokens, roughly as much as a page of text.
- **Model:** Ministral 3 3B only needed Mistral's image part (842 MB).
- **How it works:** The browser shrinks images and draws scanned pages with PDF.js. No new package. Only the encrypted original is stored, the smaller images are created again when needed.
- **Setting:** The company states with MODEL_IMAGES whether its model understands images. If not, the server rejects images with a note.
- **Protection:** The server only accepts images sent along, no addresses. Otherwise someone could make the model fetch other people's pages.
- **Alternative:** Text recognition on upload. Then scans could be searched too, but it needs more models and uploading takes longer.
- **Limit:** About 25 pages as images fit into the model. It does not see images inside Word, PowerPoint or normal PDF pages.
- **Revisit when:** company knowledge arrives. Searching needs real text there.

### 26. Projects (25 Dec 2026)
- **Decision:** A project bundles chats, files and instructions for one topic, as in ChatGPT and Claude. No new package.
- **How it works:** With every question, the model gets the current instructions and all project files in full. So older chats know new files too. Sources open project files like files in the chat.
- **Alternative:** Only pick matching passages from the files. We need that for company knowledge; for a few files, reading everything is more accurate.
- **Deleting:** All chats and files disappear with the project, including the keys of the originals. Running answers are stopped first.
- **Limit:** All files together have to fit into the model. If they do not, the app says so before sending.
- **Not included yet:** moving existing chats into a project and sharing projects. Sharing needs the login first.

### 27. Company knowledge (26 Dec 2026)
- **Decision:** The company chooses a folder with KNOWLEDGE_DIR. The server reads it and checks it every five minutes. Employees set nothing up, the model searches by itself when a question sounds like it.
- **Search:** First by meaning, then by words. Meaning needs a small additional model (SEARCH_MODEL), here bge-m3. Without it, word search remains.
- **Measured:** 11 company questions on 16 readable documents, including a long law. Word search only: 7 correct. With meaning: 11 correct, all with the right source. The test is small and some of the documents are invented.
- **No new package:** Texts and series of numbers are in SQLite, the server compares them directly. A vector database is only worth it with very many documents.
- **Visible:** Above the answer you see what was searched for. Sources open the original at the right place.
- **Limits:** Everyone who uses the chat can read everything in the folder. Permissions per department need the login first. Scanned documents are missing, the server reports them in its log.
- **Revisit when:** a company has more than about 50,000 passages or keeps its knowledge in SharePoint.

### 28. A more compact interface (26 Dec 2026)
- On computers, everything is 10 percent smaller. On phones the size stays, so that fingers can hit things.

### 29. Web search (26 Dec 2026)
- **Decision:** SearXNG (open source, AGPL) runs as a separate service next to our server. It asks DuckDuckGo, Startpage, Mojeek and Wikipedia. They only see the address of the service, not the person. Google and Bing are left out on purpose.
- **Two switches:** The company sets up the search with WEB_SEARCH_URL, otherwise it does not exist. Employees switch it on per chat, at the beginning it is always off.
- **Protection:** Search terms are only made from the typed questions, in a separate step. Files, projects, company knowledge and other websites cannot get into a search query. What was searched for is shown above the answer.
- **Word for word:** A single short question goes to the search unchanged. When rewording it, the model had written its outdated knowledge into it.
- **Either or:** With web search on, the model does not search company knowledge, so that it stays clear where an answer comes from.
- **Limits:** The model only reads the short excerpts, not the whole pages. Anyone who types something confidential sends it along. Whether using it meets all GDPR requirements has to be checked by each company's data protection officer.
- **Setup:** Install SearXNG following its instructions and use our template search-service/settings.yml. On Windows it runs in WSL. With WEB_SEARCH_START, `npm start` starts it too.
- **Revisit when:** search engines reject the service more often. The alternative is a paid search service with a contract.

### 30. Assistants (26 Dec 2026)
- **Decision:** The company provides assistants for common tasks. Each one is a text file in a folder (ASSISTANTS_DIR): a heading, one sentence of description, then the instructions. Changes apply at once.
- **Why this way:** Employees just pick a card on the start page. An admin page needs permissions and therefore the login first.
- **Company knowledge per assistant:** With the line "Company knowledge: no" it does not search the documents. In a test, the email assistant had otherwise written an internal rule into an email to the outside.
- **Distinction:** Employees already have instructions of their own in projects.
- **Revisit when:** there is a login. Then employees can create and share their own assistants.

### 31. Reliable uploads (26 Dec 2026)
- **Decision:** The content of a file decides how it is read, not its extension. So misnamed files, Office files with macros and text files of all kinds work too. Macros are never executed.
- **Size:** Up to 50 MB instead of 25. The interface checks this before uploading, because otherwise the browser only reported "server not available".
- **Messages:** Password, old format, HEIC, empty and damaged each have their own note. Red files block sending, and the app now says so.
- **Limits:** HEIC photos from iPhones, old Office formats and RTF do not work. Not tested with real company files or on a real phone.

### 32. Automated tests (26 Dec 2026)
- **Decision:** `npm test` checks the server and the parsing of answers, with the test tool that comes with Node. No further package.
- **How:** Every run starts the real server with an empty data folder. Model and web search are simulated. Real chats are never touched.
- **What is specially protected:** Files never reach the web search, originals are encrypted and disappear with the chat, other websites cannot upload anything.
- **Interface:** An invisible Chrome or Edge with an empty profile clicks and types its way through the built interface. Node controls it directly, without Playwright or another package. If there is no browser, these tests are skipped.
- **What they check there:** All important workflows, whether anything sticks out in four window sizes, and after every test that there were no errors and no request to another server.
- **Duration:** About half a minute.
- **Learned:** With `node --watch` every file failed, without it none did. That is why a test covers this way of starting too. The server tries unreadable company files again after every start and then daily.
- **Limits:** These tests do not check whether it looks good, real phones or the quality of real models. That is still done by hand.

### 33. First version: one command, a demo company, measured answers (27 Dec 2026)
- **Start:** `npm start` builds the interface, starts LM Studio, loads both models and then starts the server. A cold start took about 15 seconds on this PC. No new package.
- **Why no Docker:** The model needs the graphics card and runs in LM Studio. A container just for the small server would not have simplified anything.
- **Demo company:** Halmberg Solar GmbH is invented. Its documents come as PDF, Word, Excel and text, so that every way of reading is covered.
- **Measurement:** `npm run quality` asks the real model 16 questions, three times each. A first count reported 48 of 48 correct. Reading the answers showed that three of them were wrong, because the check only looked for a number. Since then the script also checks what must not be in an answer.
- **Model:** It stays with Ministral 3 3B because it fits on an ordinary graphics card. It makes mistakes, and the project page says so.
- **Learned:** If a request only contains item numbers, the model does not always look them up and invents prices. An additional instruction changed nothing in four of four attempts and was removed again.
- **Language:** The project began in German. This version is English throughout, and the model answers in the language of the question.

### 34. Any number of model servers, side by side (29 Dec 2026)
- **Decision:** Besides the server in `.env`, more servers and providers with an OpenAI-compatible API can be connected in the app. Models can be switched in the middle of a chat.
- **Per model instead of globally:** Context size, images and tools are read from the server where it reports them. If something is unknown, nothing is blocked. The app then explains the error if the model refuses.
- **Keys:** They stay on the server and only go to their own provider. They are stored unencrypted in the database.
- **Never a silent switch:** If a connection was removed, the chat reports that instead of asking another server. Otherwise a chat could end up in the wrong place.
- **Limit:** Tested against simulated providers, not with real cloud accounts.

### 35. Local models without LM Studio (29 Dec 2026)
- **Decision:** The app can download three Qwen3 models itself, check them against a fixed SHA-256 value and run them with llama.cpp. A model file of your own opens with `npm start -- model.gguf`.
- **Why:** The first start required a second program and two manual downloads.
- **Limits:** One text model at a time, no images. On this PC, Windows blocked the downloaded llama.cpp build because it is not signed. With Ollama installed, the app uses the llama.cpp that comes with it.
- **LM Studio stays the default** for the example company, because the measured model runs there.

### 36. An answer consists of parts (29 Dec 2026)
- **Decision:** Text, thinking, search steps and files arrive as separate events and are stored that way, together with the name of the model.
- **Before:** Everything was one text with hidden tags in it.
- **What it brings:** A search step opens and shows which files were found. Errors in the middle of an answer are explained.
- **Older chats** are translated when they are opened.
- **Learned:** The rule for naming sources was only sent along with attached files at first. All tests passed, but the small model then got 40 instead of 45 of 48 answers right and named the correct source in 33 instead of 39 of 42. Now it is also sent for company knowledge.

### 37. The company can lock the model (30 Dec 2026)
- **Problem:** With decision 34, every employee could have connected a cloud provider and sent company documents there.
- **Decision:** `MODEL_LOCKED=true` is the setting of the example company. The model menu disappears, and the server rejects other models, new connections and downloads.
- **Why on the server:** Hiding a button protects nothing.

## Order of the features

Compared with ChatGPT, Claude, Copilot, Langdock and Open WebUI. The login deliberately comes later.

1. ~~Edit questions, regenerate answers, search chats~~ (done)
2. ~~Upload Excel and PowerPoint~~ (done)
3. ~~Read images and scans~~ (done)
4. ~~Projects: chats, files and instructions bundled by topic~~ (done)
5. ~~Search company knowledge, with the same sources~~ (done)
6. ~~Web search with sources. Search terms leave the company, so it can be switched off.~~ (done)
7. ~~Assistants and templates for common tasks~~ (done, the company provides them)

Later: analyze data with code, voice input, memory, Office integration.

## Open

- The small model reads documents correctly but sometimes reproduces numbers wrongly. Real work needs a larger model.
- What is logged without reading along in chats?
- Before use in a company network: set up HTTPS. Without it, browsers block the copy button, among other things.
- A typeface of our own. Until then Instrument Sans.
- Before the second user: a login. Until then, everyone who can open the page sees all chats.
- How long are chats kept, and who decides that?
