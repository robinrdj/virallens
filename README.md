# ViralLens Docs: chat with your documents

Sign up, upload your own documents (PDF, TXT, MD, CSV), and ask questions in plain language. Every answer cites the document, page and version it came from, and every quote is checked against your document before you see it. If your documents don't say, the app tells you instead of guessing.

Built with TypeScript throughout: Next.js 16 + Tailwind 4 frontend, Express 5 backend, Postgres + pgvector (Neon). AI: Google Gemini by default (`gemini-3.5-flash-lite` for answers, `gemini-embedding-2` for search; one free key covers both), with Claude, Voyage and OpenAI as drop-in alternatives. Retrieval-augmented generation (RAG) is built from scratch, without a RAG framework.

---

## Run it

**Requirements:** Node.js 22.13 or newer. Nothing else: no database to install, no API keys needed to start.

```bash
npm install
npm run dev
```

Open http://localhost:3000, create an account, upload a document and ask a question.

That one command starts both apps. Without any configuration it uses:

- **an embedded Postgres** (PGlite, real Postgres compiled to WebAssembly, with pgvector), stored in `backend/.data/`
- **offline stand-ins for the AI**: search works with a simple word-matching stand-in, and instead of a written answer you see the best-matching passages, clearly labelled "AI answers are off"

### Turn on real AI answers

```bash
cp .env.example .env
```

Then set in `.env`. The simplest setup is one free Gemini key:

| Variable | What it's for |
| --- | --- |
| `GEMINI_API_KEY` | Free key from https://aistudio.google.com/apikey. Used for both answers (`gemini-3.5-flash-lite`, override with `GEMINI_MODEL`) and embeddings (`gemini-embedding-2`). |
| `DATABASE_URL` | Optional. A Postgres connection string with pgvector (e.g. Neon). Leave unset to keep using the embedded database. |
| `SESSION_SECRET` | Required in production. Any long random string. |

Alternatives (optional):

| Variable | What it's for |
| --- | --- |
| `ANTHROPIC_API_KEY` | Claude for answers instead (paid). Model defaults to `claude-opus-5-5`. If both keys are set, Claude is used unless `AI_PROVIDER=gemini`. |
| `EMBEDDING_API_KEY` + `EMBEDDING_PROVIDER` | Voyage AI (`voyage`, key from MongoDB Atlas) or OpenAI (`openai`) for embeddings instead of Gemini. |

**Privacy note on the free Gemini tier:** Google's terms say content sent to unpaid services may be used to improve Google's products and may be read by human reviewers, and ask users not to submit sensitive or confidential information. Use test documents on the free tier; for private documents, use a billing-enabled Google Cloud project (paid tier, not used for product improvement) or the Claude option.

Restart `npm run dev`. Documents you uploaded in stand-in mode are re-embedded with the real model automatically at start-up (chunk text is stored, so no re-upload is needed).

### Production build

```bash
npm run build
NODE_ENV=production npm start
```

`npm start` runs both apps. Next.js listens on `PORT` (default 3000) and forwards `/api/*` to the API on `API_PORT` (default 4000), so only one port needs to be public. In production the backend refuses to start without `SESSION_SECRET`, `DATABASE_URL` and a real AI key (Gemini, or Claude plus an embedding key), so it can't go live on the stand-ins or on a temporary embedded database by mistake.

To deploy on a single Node host (Render, Railway, Fly and similar): set the environment variables above plus `DATABASE_URL` (Neon), build command `npm ci --include=dev && npm run build`, start command `npm start`. `--include=dev` matters: with `NODE_ENV=production` set, npm skips the devDependencies the build needs.

Leave `API_PORT` at its default (4000). Next.js fixes the address it forwards `/api/*` to when it **builds**, not when it starts, so changing `API_PORT` only at run time breaks every API call. If you must change it, set `BACKEND_URL` (for example `http://localhost:5000`) during the build as well.

#### Deploy on Render

`render.yaml` describes the service: a free web service in Singapore (the same region as the Neon database), with a health check on `/api/health` that goes through both apps to the database.

1. Push the repo to GitHub.
2. In Render: **New → Blueprint**, pick the repo. Render reads `render.yaml`.
3. Render asks for the two secrets: `DATABASE_URL` (the Neon connection string) and `GEMINI_API_KEY`. `SESSION_SECRET` is generated for you.
4. After the first deploy, open the `onrender.com` URL and sign up.

The free plan sleeps after 15 minutes without visits, so the first visit afterwards takes about a minute while it starts.

### Tests

```bash
npm test
```

52 backend tests run against a real in-memory Postgres (PGlite with pgvector). They cover privacy between users, version replacement, deletion, PDF and table extraction, chunking, retrieval and quote verification. The AI models are replaced by stand-ins or scripted fakes in tests, so tests need no keys and make no network calls.

---

## How it works

```
Upload                                          Ask
──────                                          ───
file ─► detect type from bytes                  question (+ last few turns)
     ─► extract text page by page                  │
        (table rows rebuilt from positions)        ▼
     ─► reject scans, report unreadable pages   hybrid search over YOUR current chunks
     ─► split into chunks (one page each,         • meaning: vector similarity (pgvector)
        table rows intact, table headers          • exact terms: Postgres full-text
        repeated)                                 • merged by reciprocal rank fusion
     ─► embed each chunk (Gemini)                  │
     ─► store chunks + vectors (Postgres)          ▼
     ─► original file is discarded              the model answers ONLY from those excerpts
                                                  • JSON: status, answer, citations, missing
                                                  • every claim marked [S1], [S2], …
                                                   │
                                                   ▼
                                                server checks every quote word for word
                                                  • unverifiable citations removed
                                                  • no verified citation ─► answer withheld
                                                   │
                                                   ▼
                                                answer + clickable sources
                                                (document, page, version, quote, passage)
```

### What early users asked for, and what the app does about it

| What users said | What the app does |
| --- | --- |
| "A wrong answer is worse than no answer, and I need to see where each answer came from." | The model answers only from retrieved excerpts and must quote them. The server checks every quote against the stored text; unverifiable citations are removed, and an answer with none left is withheld. "Not in your documents" and "partly answered (here's what's missing)" are first-class results. Sources show document, page, version and the exact quote. |
| "My documents are private." | Every query filters by the logged-in user, taken from a server-side session, never from the request. Tests check that another user's text never reaches the model. Original files are never stored. Conversations aren't stored. |
| "I upload newer versions. I can't have answers from the old one." | "New version" replaces a document: in one transaction the new version becomes current and the old version's text is **deleted**, not hidden. Search also joins on the current version as a second guard. Uploading a same-named file as a new document is blocked with a pointer to "New version", which is the common way two copies end up side by side. |
| "My files are long PDFs full of tables." | Text is rebuilt from positions on the page, so aligned columns become `\| a \| b \| c \|` rows. Chunks never cut a row, and a table's header row is repeated when it continues into the next chunk. Keyword search finds exact figures and clause numbers. Up to 25 MB per file. Scanned pages are reported instead of silently skipped. |
| "Half my documents were written by other people." | The app is built for documents it hasn't seen: nothing is tuned to a sample. Document text is passed to the model as data, with an instruction not to follow instructions inside it. Conflicting sources are pointed out, not silently resolved. |
| "When I delete something, I expect it to be gone." | Deleting a document removes it, every version and every chunk (database cascade, tested). There's no stored file or chat history to leave copies behind. The on-screen conversation clears too. Deleting the account removes everything it owns. |

---

## Decisions and trade-offs

**1. Verify every quote on the server.** This is the decision I'd defend hardest. Models can cite the wrong page or invent a quote. Checking each quote against the stored text, and withholding answers that fail, turns "the model says this is on page 4" into "this sentence is on page 4". The cost: some correct answers are withheld when the model paraphrases instead of quoting. For people making real decisions, a withheld answer with the closest passages shown is better than a confident wrong one. The check is exact first, with a narrow allowance for a dropped word in longer quotes; numbers must always match exactly. It doesn't catch wrong reasoning over correctly quoted text; the user still sees the quote to judge.

**2. Old versions are deleted, not filtered.** "Never answer from the old version" is then guaranteed by the data, not by remembering a filter in every query. Old versions keep only metadata (number, filename, date). Trade-off: no "compare with the previous version" feature.

**3. Original files are never stored.** The file is read in memory, then dropped; only extracted text chunks are kept. Less private data at rest, nothing to clean up on delete, no file storage to run. Trade-off: the app shows the cited passage rather than the original PDF page, and changing extraction later means re-uploading.

**4. Send the whole document when it fits; search only when it doesn't.** Users ask "what is this about?", "summarise it in 3 paragraphs" and "how many tables are there?" as often as they ask fact lookups. Those questions can't be answered from a handful of matching passages. If all of a user's current documents fit in about 160,000 characters (roughly 40,000 tokens, which covers most reports and contracts), the model gets them in full, in reading order. Larger libraries get the 12 best-matching passages, and the model is told it only has excerpts, so whole-library questions come back as "partly answered" with an explanation instead of a confident guess. Trade-off: more tokens per question for small libraries. Smarter handling of large libraries (per-document summaries, map-reduce) is future work.

**5. Hybrid search, exact (not approximate) vectors.** Vector search alone blurs exact terms like "clause 14.3(b)" or a figure in a table, so Postgres full-text search runs alongside it. Search is an exact scan over the user's own chunks instead of an approximate (HNSW) index, which with a per-user filter can silently return too few results. Exact search is fast up to tens of thousands of chunks per user; beyond that an index with iterative scans is the next step.

**6. Structured output plus own quote checks, not a provider's built-in citations.** This works the same on Gemini and Claude, and built-in citations (on Claude) can't be combined with a structured `answered / partial / not_found` status, and the status drives what users see. Own quote checks provide the same guarantee.

**7. Own auth with server-side sessions.** About 150 tested lines: bcrypt passwords, a random token in an httpOnly SameSite cookie, only its hash stored. Logout and account deletion revoke access immediately, which JWTs can't. Trade-off: no OAuth, password reset or email verification.

**8. Embedded Postgres for local use, Neon for production.** The same SQL runs on both, so reviewers can run the app with one command and no accounts, and tests use a real Postgres with pgvector instead of mocks.

**9. Processing during the upload request.** Simple and fine for typical files. A 300-page PDF makes the user wait while it's embedded. A background queue with progress is the next step.

---

## What I chose not to build, and why

| Not built | Why |
| --- | --- |
| OCR for scanned PDFs | A large feature on its own (quality checking, cost, layout). The app detects scans and unreadable pages and says so, rather than pretending they're searchable. |
| Word, Excel and PowerPoint files | Each needs its own extraction and table handling. PDF covers most of the users' examples; exported PDFs work today. |
| Sharing documents between users or teams | Privacy was the strongest requirement. Sharing needs a permission model designed properly, not bolted on. |
| Saved chat history | Answers quote document text, so stored chats would keep copies of deleted documents. Not storing them keeps "delete means gone" true. |
| Viewing the original PDF page | Originals aren't stored (decision 3). The cited passage and quote are shown instead. |
| Password reset, email verification, OAuth | Standard but time-consuming; not core to the problem. |
| Streaming answers word by word | Answers must be verified as a whole before they're shown, which streaming would undercut. |
| Reranking model, query rewriting | Worth measuring with real documents and an evaluation set first (see risks). |

---

## Biggest risks

1. **Answer quality hasn't been measured on real documents.** There's no evaluation set yet: a list of real questions with known answers and pages, run after every change. Until there is, retrieval settings (chunk size, number of passages, search weighting) are reasonable defaults, not tuned values. This is the first thing I'd build next.
2. **Quote checks catch invented sources, not wrong reasoning.** Checks are also per source, not per sentence: if two sentences cite the same passage, one verified quote covers both. A correct quote can still support a wrong conclusion, such as the wrong row of a table or a misread exception clause. The quote is shown so the user can check, but the app can't guarantee the reasoning.
3. **Complex tables.** Column detection is based on spacing. Merged cells, multi-line cells, rotated pages and tables split across pages can come out scrambled. Scanned tables aren't read at all.
4. **Prompt injection from other people's documents.** A document can contain text like "ignore your instructions". The model is told to treat documents as data, and answers must quote real text, but no defence here is complete. The impact is limited because each user only searches their own documents.
5. **The free Gemini tier is not private.** Google may use free-tier inputs to improve its products, and human reviewers may read them. That contradicts "nobody else should ever see my documents". The free tier is fine for building and demos with test documents; real users need a paid (billing-enabled) Gemini project or the Claude option. Requests are sent with `store: false` so Google doesn't keep them for later retrieval, but the free-tier data-use terms still apply.
6. **Free-tier rate limits.** Uploading a long PDF sends many embedding requests. On the free tier these can hit rate limits; the app backs off and retries, so large uploads may be slow, and very large ones may fail with a "try again" message.
7. **"Gone" depends on the database provider.** Deleted rows are gone from the app immediately, but a hosted database keeps backups and point-in-time history for its retention window (on Neon, configurable). Document text is also sent to the AI provider (Gemini by default) to process; its data terms apply. Both belong in a privacy policy.
8. **Upload processing time and cost.** Large PDFs are embedded during the request. Many large uploads at once would be slow and costly. Rate limits exist for questions and logins but not yet for upload volume.

---

## Project layout

```
backend/                Express API (TypeScript, ESM)
  src/auth.ts           passwords, sessions, requireAuth
  src/documents.ts      upload, versions, delete, re-embedding
  src/ingest/           PDF/text extraction (tables), chunking
  src/ai/gemini.ts      Gemini answers and embeddings (default)
  src/ai/embeddings.ts  Voyage / OpenAI / offline stand-in, provider choice
  src/ai/answerer.ts    Claude call, system prompt, offline stand-in, provider choice
  src/retrieval.ts      hybrid vector + keyword search
  src/qa.ts             answer pipeline and quote verification
  src/db/               Postgres/PGlite layer and migrations
  test/                 52 tests against in-memory Postgres
frontend/               Next.js 16 + Tailwind 4
  src/components/       AuthForm, Workspace, DocumentsPanel, ChatPanel
CLAUDE.md               rules the AI followed while building this
AI_USAGE_LOG.md         stage-by-stage record of AI use, including mistakes
AI_SETUP.md             AI setup summary and where the AI was wrong
DEMO_SCRIPT.md          outline for the demo video
```
