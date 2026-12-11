# AI usage log

A running record of how AI was used to build ViralLens: what was asked, what the AI produced, what was changed by hand, and where it was wrong. The entries feed `AI_SETUP.md`.

Format per stage: goal, what the AI did, what was checked, what was wrong or changed, commit.

---

## Stage 1: Repo and project docs

**Date:** 2026-12-10
**Goal:** Create the git repository, ignore rules, environment template, and the project rules and logs.

**What the AI did:**
- Created `.gitignore` (excludes `.env`, `node_modules`, uploads and build output).
- Created `.env.example` with placeholder values only.
- Created `CLAUDE.md` with the product rules (privacy, versions, delete, grounded answers, secrets) and the working rules.
- Created this log and `AI_SETUP.md`.

**What was checked:**
- The folder was empty and not yet a git repo. Git identity was already configured.

**Where the AI was wrong or needed correction:**
- None yet.

**Decisions:**
- Stages 6 and 7 use a stand-in for Claude and embeddings until real keys are supplied after the app is built.
- Commit messages carry the Co-Authored-By line from the setup.

---

## Conversation before Stage 2

- The user asked for the plan in 8 stages instead of 4, with an automatic commit after each stage.
- The user will give the API keys (Claude, embeddings) only after the app is built. Until then, `.env` holds placeholders.
- The user picked Neon (hosted Postgres) over local Docker. They'll provide the connection string later.
- The user switched the model from Haiku 5.5 to Opus 5.5. Commit attribution changed to match.

---

## Stage 2: Backend skeleton

**Date:** 2026-12-10
**Goal:** Express in TypeScript, config loading, database layer, migrations, health check, first tests.

**What the AI did:**
- Set up npm workspaces at the root and the `backend/` package (Express 5, TypeScript, ESM).
- `src/config.ts` reads the root `.env`, treats placeholder values as unset, and refuses to start in production without `SESSION_SECRET`.
- `src/db/index.ts` gives one small database interface with two implementations: a `pg` pool for Neon, and embedded PGlite when no `DATABASE_URL` is set. Migrations are tracked in a `schema_migrations` table.
- Health endpoint `/api/health` and JSON 404s for unknown API routes. The error handler never returns internal details.
- Tests with Vitest and Supertest against in-memory PGlite.

**Decision:** Embedded PGlite as the fallback database. Without it, nothing could run until the Neon URL arrives. It's real Postgres compiled to WASM, so the same SQL (including pgvector) runs locally, in tests and on Neon. It also means reviewers can run the app with no database account.

**Where the AI was wrong (two cases):**
1. **Wrong import path for pgvector.** The AI imported `@electric-sql/pglite/vector`, which existed in older PGlite versions. In the current version (0.6.3), pgvector moved to a separate package, `@electric-sql/pglite-pgvector`. Caught by the TypeScript compiler (`Cannot find module`). Fixed by checking the installed package's exports and npm, then installing the new package.
2. **pgvector silently not loaded.** The AI wrote `new PGlite(undefined, { extensions: { vector } })` for the in-memory case. This compiles, but PGlite ignores the options when the first argument is `undefined`, so the test failed with `extension "vector" is not available`. Caught by the health test that checks pgvector works. Confirmed with a small script comparing both constructor forms, then fixed by always passing a single options object. A comment in the code points here.

**Lesson:** The AI's memory of library APIs can be out of date. A test that exercises the real dependency (not just the types) caught the second error, which the compiler couldn't.

**What was checked:**
- `tsc --noEmit` passes.
- 3 tests pass: health, pgvector distance query, JSON 404.
- The server starts with on-disk PGlite and `/api/health` returns `{"ok":true,"db":"pglite"}`.

---

## Stage 3: Frontend skeleton

**Date:** 2026-12-10
**Goal:** Next.js and Tailwind app with a landing page, a workspace page, an API client, and one command to run everything.

**What the AI did:**
- Scaffolded `frontend/` with `create-next-app@16.5.1` (TypeScript, Tailwind 4, App Router), then removed the sample files.
- Next.js rewrites forward `/api/*` to the Express backend. The browser only talks to one origin, so the login cookie stays first-party and the backend needs no CORS.
- Colour tokens (light and dark) in `globals.css`, a landing page, a placeholder workspace at `/app`, and `src/lib/api.ts` (a small fetch wrapper that turns server errors into readable messages).
- Root `npm run dev` starts both apps together.

**How the AI handled a version it didn't know:** The scaffold wrote `frontend/AGENTS.md` saying this Next.js version has breaking changes and to read the bundled docs first. The AI read `node_modules/next/dist/docs` for rewrites before writing the config, instead of relying on memory. It also confirmed the 10MB "proxy" body limit only applies to middleware, not to rewrites, which matters for file uploads.

**Where the AI was wrong:**
- **Removed a required config flag.** While rewriting `next.config.ts`, the AI dropped `partialPrefetching: true` from the scaffold, treating it as optional. The build warned that this version needs it alongside `cacheComponents`. Fixed by restoring it.
- **Type error in the API client.** An `a && b && String(x) || fallback` expression had type `{}` rather than `string`. Caught by the build's type check and rewritten more plainly.

**What was checked:**
- `next build` and `eslint` pass.
- `npm run dev` from the root starts both apps. `GET localhost:3000/api/health` returns `{"ok":true,"db":"pglite"}` through the rewrite. `/` and `/app` return 200.

---

## Stage 4: Accounts

**Date:** 2026-12-10
**Goal:** Sign up, log in, log out and delete account, with a trusted per-user identity for every later query.

**What the AI did:**
- Tables `users` (unique email, case-insensitive) and `sessions`.
- Passwords hashed with bcrypt (cost 12).
- Server-side sessions: a random 32-byte token goes in an httpOnly, SameSite=Lax cookie (Secure in production). The database stores only the token's SHA-256 hash.
- `requireAuth` middleware sets `req.user` from the session. It's the only trusted source of identity, as required by `CLAUDE.md`.
- Routes: `POST /api/auth/signup`, `/login`, `/logout`, `GET /me`, `DELETE /account`. Rate limit on signup and login (30 per 15 minutes per IP).
- Frontend: `/login` and `/signup` forms, and a workspace at `/app` that redirects to `/login` without a session and has a log-out button.

**Decisions:**
- **Server-side sessions instead of JWTs.** With a JWT, logging out only deletes the browser's copy; a stolen token keeps working until it expires. With a session table, logout and account deletion revoke access immediately. The cost is one indexed query per request, which is negligible here.
- **Own auth code instead of an auth library.** About 150 lines, no third-party service, and every line is covered by tests. A library would add a dependency and configuration for features this version doesn't use (OAuth, email verification).
- **Same error for wrong password and unknown email,** with a dummy bcrypt check so timing doesn't reveal which emails have accounts. Signup still says "account exists", which reveals that an email is registered; acceptable for this version and noted as a risk.

**Where the AI was wrong:**
- Nothing caught in this stage.

**What was checked:**
- 8 new tests pass (11 total): signup sets an httpOnly SameSite cookie, duplicate email in any case is rejected, invalid input returns 400, wrong password and unknown email get the same error, forged cookies are rejected, a token replayed after logout fails, only token hashes are stored, account deletion removes the user and sessions.
- Through the frontend (`localhost:3000/api/...`): signup, `/me`, logout, then `/me` returns 401.
- `next build` and `eslint` pass.

---

## Stage 5: Upload, extraction and document list

**Date:** 2026-12-10
**Goal:** Upload PDF and text files, extract text page by page (keeping tables readable), list documents, delete them.

**What the AI did:**
- Tables `documents` (what the user names and manages) and `document_versions` (each upload). The database enforces at most one current version per document.
- `src/ingest/extract.ts`: PDF text extraction with pdfjs-dist v6, page by page. Text pieces are regrouped into lines by position; wide gaps between pieces become column breaks, and runs of multi-column lines are written as `| a | b | c |` rows so the model can read tables.
- File type is decided from the file's bytes (`%PDF-` header, no NUL bytes for text), not the browser's claim. Supported: PDF, TXT, MD, CSV, up to 25 MB.
- Clear errors for scanned PDFs (no OCR), password-protected or damaged PDFs, empty files and unsupported types.
- Routes: `GET /api/documents`, `POST /api/documents`, `DELETE /api/documents/:id`. Every query includes the user's ID. Someone else's document gets the same 404 as a missing one.
- Frontend: documents panel with upload, list (version, pages, size) and a two-step delete (no browser pop-up).

**Decisions:**
- **The original file is never stored.** It's held in memory while it's read, then dropped. Only the extracted text is kept (as chunks, from Stage 6). Less private data at rest, nothing to clean up on disk when a document is deleted, and no file storage to run in production. The cost: the app can't show the original PDF page, only the cited text, and re-indexing needs a re-upload.
- **Reject scanned PDFs instead of indexing nothing.** A scan with no text layer would upload "successfully" and then never answer anything, which is worse than a clear message.
- **Processing happens during the upload request.** Simple and good enough for typical files. Very large PDFs make the user wait; a background job queue is listed as future work.

**Where the AI was wrong:**
1. **Wrong claim about the Next.js upload size limit (Stage 3, caught here).** In Stage 3 the AI read the docs and concluded the 10 MB body limit applied only to middleware, not to rewrites. A real 15 MB upload through the frontend failed with a 500: the Next.js log showed "Request body exceeded 10MB" and the backend got a cut-off upload. Caught by testing uploads through the frontend URL rather than directly against the backend. Fixed by setting `experimental.proxyClientMaxBodySize: "30mb"` (above the backend's 25 MB limit, so users get the backend's clear "file too large" message). Also mapped aborted uploads to a 400 instead of a 500.
2. **Outdated pdfjs options.** The AI used `isEvalSupported: false`, which pdfjs v6 removed (the risky code path it guarded is gone), and passed a Windows path with a trailing `\` for fonts, which pdfjs rejects. Caught by the type checker and by the extraction tests.

**What was checked:**
- 11 new tests (22 total) pass: page numbers kept, table rows rebuilt from a generated PDF, normal words not split into columns, upload and list, text and Markdown accepted, binary and Word files rejected, scanned and damaged PDFs rejected with clear messages, login required, another user can't see or delete your document, delete removes all versions, malformed IDs return 404.
- Through the frontend: a 15 MB file uploads (201), a 26 MB file gets "File is too large (25 MB max)." (413).

---

## Stage 6: Chunking, embeddings and versions

**Date:** 2026-12-10
**Goal:** Turn each upload into searchable chunks, support new versions that fully replace old ones, and keep delete complete.

**What the AI did:**
- `src/ingest/chunk.ts`: chunks of about 1,200 characters with 200 characters of overlap. A chunk never spans two pages (so each citation is one exact page), never cuts a table row, and repeats the table's header row when a table continues into the next chunk.
- `src/ai/embeddings.ts`: one `Embedder` interface with three implementations: Voyage AI (default), OpenAI, and an **offline stand-in** that hashes words into vectors. The stand-in is used until a real key is supplied, as agreed. It's labelled in code, logs and docs, and production refuses to start without a real key.
- `chunks` table: text, page, owner, 1024-dimension vector, the embedding model's name, and a full-text index (used for keyword search in Stage 7).
- New version (`POST /api/documents/:id/versions`): in one transaction, the new version becomes current and the old versions' chunks are deleted. Old versions keep only metadata (number, filename, date) for history.
- Everything slow or failure-prone (reading, chunking, embedding) runs before anything is written, so a failed upload leaves nothing behind.
- When the embedding model changes (for example, the stand-in is swapped for Voyage), the server re-embeds stored chunks at start-up. This works because chunk text is stored, even though original files aren't.
- Frontend: "New version" button per document, a confirmation that answers now use only the new version, and a warning listing pages with no readable text.

**Decisions:**
- **Old versions' text is deleted, not just hidden.** "Answers must not come from the old version" is then guaranteed by the data, not by remembering a filter in every query.
- **Same-name uploads are blocked.** Uploading `Handbook.pdf` when you already have `Handbook.pdf` returns a message pointing to "New version". An identical file is also rejected. This closes the most likely way stale answers sneak in: two copies side by side.
- **No approximate vector index (HNSW).** With a per-user filter, an approximate index can silently return too few results. An exact scan over one user's chunks is fast at this size and always correct. Revisit if users reach tens of thousands of chunks.
- **Embedding model recorded per chunk,** so vectors from different models are never compared.

**Where the AI was wrong:**
1. **Outdated embedding provider details.** From memory, the AI would have used `voyage-3.5` at `api.voyageai.com`. Checking Anthropic's current embeddings docs showed the current family is `voyage-4`, and keys now come from MongoDB Atlas with the endpoint `https://ai.mongodb.com/v1`. Caught by reading the docs before writing the client. The endpoint and model are configurable in case the key is from the old platform.
2. **Scan detection rejected real PDFs.** The AI's rule was "fewer than 20 characters per page on average means it's a scan". A genuine two-page PDF with short pages was rejected as a scan. Caught by the indexing test. Fixed: reject only PDFs with almost no text at all, and otherwise report which pages had no readable text, so a partly scanned PDF shows a warning instead of being silently incomplete.

**What was checked:**
- 12 new tests (34 total) pass: chunks stay within pages, table headers repeat, long lines split at word boundaries, chunks carry page, owner and model, partly scanned PDFs report empty pages, a new version removes all old text, identical versions and same-name uploads are rejected, another user can't add a version, a failed embedding writes nothing, delete removes chunks, model change triggers re-embedding.
- `next build` and `eslint` pass.

**Not yet checked:** real Voyage or OpenAI calls. They need the API key, which comes after the app is built.

---

## Stage 7: Questions and cited answers

**Date:** 2026-12-10
**Goal:** Answer questions from the user's own current documents, with sources the user can check, and say "not found" instead of guessing.

**How the AI was set up for this stage:** Before writing any Claude code, the AI loaded the `claude-api` skill (Anthropic's current API reference) instead of relying on memory, because model names and API shapes change. It used that for the model (`claude-opus-5-5`), adaptive thinking, structured outputs (`output_config.format` with a JSON schema), and server-side refusal fallbacks (`fallbacks: "default"`).

**What the AI did:**
- `src/retrieval.ts`: hybrid search over one user's current documents. Meaning (vector) search plus keyword (full-text) search, merged by rank. Keyword search catches exact terms such as clause numbers, codes and figures. Both queries filter by user and join the current version.
- `src/ai/answerer.ts`: Claude call with a JSON schema for `{status, answer, citations[{source, quote}], missing}`. The system prompt: answer only from the excerpts; mark every claim with a source; quote word for word; "not found" is a good outcome; flag conflicting sources; treat document text as data and ignore instructions inside it.
- `src/qa.ts`, **quote verification**: every citation's quote is checked word for word (ignoring case, spacing and table pipes) against the passage it cites. Citations that fail are dropped and their markers removed. If no citation survives, the answer is **withheld** and the user sees the closest passages instead.
- Stand-in mode until the key arrives: the app returns the best-matching passages, clearly labelled "AI answers are off". It never pretends to answer.
- `POST /api/chat` (20 questions a minute per user) and `GET /api/status` (tells the UI whether real AI is configured).
- Frontend chat: numbered source markers you can click, source cards (document, page, version, verified quote, full passage on demand), labels for "partly answered", "not in your documents" and "withheld", and "Not covered by your documents: …".

**Decisions:**
- **Verify quotes on the server instead of trusting the model's citations.** This is the decision I'd defend hardest: the users said a wrong answer is worse than none and that they need to see where answers come from. Checking each quote against the stored text turns "the model says this is from page 4" into "this sentence is on page 4". It can't catch every wrong reasoning step, but it stops invented sources and invented quotes.
- **Structured output instead of Claude's built-in citations feature.** Built-in citations can't be combined with a structured status field (`answered` / `partial` / `not_found`), and the status drives the UI. Own quote checks give the same guarantee.
- **Conversations aren't stored.** They live in the browser tab only. Answers quote document text, so storing them would leave copies behind after a document is deleted. Deleting a document or uploading a new version also clears the on-screen conversation.
- **Follow-ups:** the last few turns go to the model, and the previous question is added to the search query so "and yearly?" still finds the pricing table.

**Where the AI was wrong:**
- Nothing caught in this stage. The skill check prevented one likely mistake: from memory, the AI would have used the older `thinking: {type: "enabled", budget_tokens: N}`, which this model rejects with an error.

**What was checked:**
- 17 new tests (51 total) pass: quote matching (case, spacing, table pipes, ellipses in order; rejects paraphrases, changed numbers and very short quotes), fabricated citations stripped, unverifiable answers withheld, "not found" passed through, sources escaped and wrapped as data, verified citations carry the right page, another user's text never reaches the model, replaced versions never retrieved, exact clause numbers found by keyword search, stand-in mode labelled, no model call for users without documents, history passed for follow-ups, input validation and login.
- Through the frontend in stand-in mode: uploaded a 2-page PDF with a pricing table and asked "How much is the Pro plan per year?". The top passage was page 2 with the table rows intact (`| Pro | $25 | $250 |`).

**Not yet checked:** real Claude answers and real embeddings. Both need the API keys.

---

## Stage 8: Hardening, production start and final docs

**Date:** 2026-12-10
**Goal:** Close gaps, make the app runnable in production, and write the submission docs.

**What the AI did:**
- "Delete account" in the UI (two-step, no browser pop-up). A new test checks that deleting an account removes every document, version, chunk and session.
- Expired sessions are cleaned up at login.
- Security headers: no MIME sniffing, no framing, no referrer leaks, and `Cache-Control: no-store` on every API response (they contain private data).
- Root `npm start` runs both apps from the production build.
- The backend listens on `API_PORT` instead of `PORT`, because hosting platforms set `PORT` for the public web process and both apps would have tried to take it.
- Production refuses to start on the stand-ins (no keys) or without `SESSION_SECRET`.
- Wrote `README.md` (run, how it works, user needs mapped to features, decisions, what wasn't built, risks), finished `AI_SETUP.md`, and added `DEMO_SCRIPT.md`.

**Where the AI was wrong:**
- **Port clash in deployment.** The backend read `PORT`, which Next.js also uses. Locally this never showed up, because `.env` is only loaded by the backend. On a host that sets `PORT`, both processes would have competed for it. Caught while writing the deployment instructions, by checking which variables each process reads. Fixed by renaming to `API_PORT`.

**What was checked:**
- 52 backend tests pass. `npm run build` (both apps) and `eslint` pass.
- `npm start` from the production build: health check OK, `/api/status` reports stand-in mode, security headers present on pages.
- With `NODE_ENV=production` and no keys, the backend stops with "EMBEDDING_API_KEY must be set in production".

**Not done (needs the user):**
- Real API keys: Claude answers and Voyage embeddings haven't been run against the real services yet.
- Neon connection string and deployment to a public URL.
- Testing with the user's own real documents (especially tables), and recording the demo video.

---

## After Stage 8: switching to the free Gemini API

**Date:** 2026-12-11
**Asked:** The user set up Neon, then asked whether a free API could replace Claude, since the brief doesn't require Claude. Gemini was fine with them.

**What the AI did:**
- Before writing code, read Google's current docs and terms (through a web-fetch helper) and then the installed `@google/genai` SDK's type definitions.
- `src/ai/gemini.ts`: answers through the Interactions API (`ai.interactions.create`) with a JSON schema response format, low thinking, and `store: false`; embeddings with `gemini-embedding-2` at 1024 dimensions (same database column, so no migration). Retries with backoff on rate limits, because free-tier limits are low.
- The same system prompt, quote verification and "withhold if unverified" rule apply to Gemini answers; only the model call changed.
- Provider choice is automatic from whichever keys are set (`GEMINI_API_KEY` alone covers answers and embeddings). Claude, Voyage and OpenAI remain as options.
- README: Gemini setup, and two new risks (free tier isn't private; free-tier rate limits on large uploads).

**Decision:** Gemini on the free tier for building and the demo, clearly documented as not suitable for real private documents. Google's terms for unpaid services say inputs may be used to improve Google's products and read by human reviewers, and say not to submit sensitive information. That directly conflicts with the brief's "my documents are private", so it's stated as a risk rather than hidden. The fix is a billing-enabled project or Claude, with no code change.

**Where the AI was wrong:**
1. **Out-of-date picture of the Gemini API.** From memory, the AI expected `generateContent` with `responseSchema` and Gemini 2.x model names. The current docs (which have moved to aistudio.google.com) use a newer Interactions API and Gemini 3.5–4 models; 2.0 models are shut down and 2.5 is deprecated. Caught by reading the docs first, then confirming every field (`system_instruction`, `response_format`, `generation_config.thinking_level`, `store`, `output_text`) in the installed SDK's type definitions before writing code.
2. **Tests could have hit the real database.** Once the user added a real `DATABASE_URL` to `.env`, the tests loaded it too. They crashed on an unrelated config error first, but the next run would have created test users in the user's Neon database. Caught while investigating that crash. Fixed: tests never load `.env`, and an explicitly requested in-memory test database always wins over `DATABASE_URL`.
3. **Empty values broke start-up.** `EMBEDDING_BASE_URL=` (empty, copied from the template) failed the URL check, so the app wouldn't start. Fixed: empty values count as "not set". Also, a leftover `EMBEDDING_PROVIDER=voyage` with no Voyage key now falls back to Gemini with a warning, instead of silently using the stand-in.

**Also noticed:** the user first pasted the real Neon connection string into `.env.example`, which is committed to git. The AI flagged it before committing, and the user moved it to `.env`. The user also pasted the database password in the chat, so the AI recommended resetting it in Neon before deploying.

**What was checked:**
- `tsc` passes against `@google/genai` 3.9.0's types. 52 tests pass, isolated from `.env`.
- The app starts against Neon (`/api/health` returns `"db":"postgres"`), on stand-ins until the Gemini key is added.

**Not yet checked:** a real Gemini call. That needs the user's key.

---

## First real test with Gemini

**Date:** 2026-12-11
The user added `GEMINI_API_KEY`. The AI ran the app against Neon with real Gemini calls, using a temporary account that it deleted afterwards.

- Start-up: `database: postgres, embeddings: gemini:gemini-embedding-2, answers: gemini:gemini-3.5-flash-lite`.
- Upload of a 2-page PDF with a pricing table: about 3 seconds, 2 chunks.
- "How much does the Pro plan cost per year?" → answered "$250 per year", citing page 2 with the verified quote `| Pro | $25 | $250 |`.
- "What is the notice period to terminate, and what is the late payment fee?" → both facts, cited to page 1.
- "Does the agreement allow pets in the office?" → `not_found`, with no guess.
- After uploading version 2 (Pro $290, notice 90 days), the same questions returned only the new values, cited as v2.

**Limitation noticed:** quote checks work per source, not per sentence. In the two-part answer, both sentences cited S1, but the one quote supplied covered only the notice period. The late-fee sentence was true and its text is in S1, but no quote backed that exact sentence. A stricter version would require one verified quote per cited sentence. Added to the risks.

---

## Browser check in Chrome

**Date:** 2026-12-11
The AI used the Claude in Chrome extension to go through the app as a user, with real Gemini calls and a temporary account it deleted at the end.

**Checked and working:**
- Landing page, sign-up (a too-short password is caught with a clear message), redirect to the workspace.
- Upload of a 2-page PDF with a table (handed to the page's file input, because the native file picker can't be automated): "Reading and indexing…", then the card shows v1, 2 pages.
- Question about the table: "$250 annually", source card with document, page 2, v1 and the table-row quote. "Show full passage" shows the whole table. Clicking a source marker highlights its card.
- Follow-up "And what about Enterprise?" → "$900 annually": conversation context works.
- Unanswerable question → "NOT IN YOUR DOCUMENTS" plus what's missing.
- New version: the card shows v2; a two-part question returned only the new values ($290, 90 days), each cited v2. Re-uploading the same file as a separate document was blocked with a clear message.
- Delete document: two-step in-page confirmation, then the list empties and the conversation clears.
- Delete account: returns to the home page; the session is ended and the deleted account can't log in.
- No errors in the browser console.

**Where the AI was wrong:**
- **Desktop layout overflowed.** In Stage 7 the AI gave the workspace `h-dvh` (one screen tall) but left `flex-1` on it, which lets the content stretch it. Once a few answers built up, the whole page scrolled and the question box was pushed below the window. Not visible in any test, because tests don't render pages. Caught by measuring the page in Chrome (820px of content in a 776px window). Fixed with `md:flex-none md:overflow-hidden`; re-measured at exactly 776px.

**Not checked:**
- **Phone layout.** Resizing the window had no effect (Chrome was maximized), and previewing in a frame was blocked by the app's own `X-Frame-Options: DENY` header, which confirms the header works. Left unverified rather than weaken the header.
- **The "New version" and "Upload" buttons themselves** open the system file picker, which can't be automated. The upload code they call was exercised.

**Noticed:** some answers took 15–20 seconds on the free Gemini tier. The log didn't show whether this was slow responses or rate-limit retries, because retries weren't logged. Added a log line for each retry.

---

## Answer quality and the sources display (user feedback)

**Date:** 2026-12-11
**User feedback:** with an 11-page PDF of tables, "what is this pdf about?" got a one-line answer, and "how many tables are there and can you summarise the entire pdf in 3 paras" got "Answer withheld". The user also found "Show full passage" confusing.

**Root causes (AI design mistakes):**
1. **Only 8 passages were ever sent to the model.** That suits fact lookups but can't support overviews, summaries or counts across a document. With fragments, the model wrote a thin answer or one whose quotes failed the check, so it was withheld.
2. **The prompt said "keep answers short"**, which overrode requests like "in 3 paragraphs".
3. **Quote checking was all-or-nothing exact matching**, so a single dropped word sank a correct citation.
4. **Unclear UI:** "Show full passage" didn't say what it shows, and the fallback cards showed a chunk's first line (often just a heading like "Design and build").

**What changed:**
- **Whole-document context for small libraries.** If all of a user's current documents fit in about 160,000 characters (roughly 40,000 tokens, which covers most reports and contracts), the model gets all of them, in reading order, labelled as complete. Bigger libraries still get the 12 best-matching passages, and the model is told it only has excerpts, so whole-document questions come back "partial" with an explanation.
- **Prompt:** match the answer length to the question and follow requested formats; how to handle summaries and counts; quotes must be one exact phrase or sentence of 5 to 25 words from a single line.
- **Quote checking:** still exact first. Quotes of 5+ words may also match nearly exactly (85% of the words in order within a passage window of similar length), but every number must match exactly. This forgives a dropped word but not a paraphrase or a changed figure. A quote found in the neighbouring chunk of the same document is credited to its real page. Grouped markers like `[S3, S4]` are handled.
- **Gemini:** thinking level raised from low to medium. The SDK's silent retries are off; the app's own retries are logged, and there are more of them (4 retries over about 15 seconds). If the provider is still busy, the user gets "The AI service is busy right now… try again in a minute" instead of a generic error.
- **Sources UI:** a "Where this answer comes from" heading explains that each quote was found word for word. Cards read "document · page N", table rows show as "Pro · $25 · $250", "Show more from page N" replaces "Show full passage", and fallback cards show a real snippet under "Related parts of your documents".

**Checked with real Gemini** (6-page report with 4 captioned tables, temporary account, deleted afterwards):
- "what is this pdf about?" → an overview covering every section.
- "how many tables… summarise in 3 paras" → "There are 4 tables" (correct), then 3 paragraphs citing all 6 pages, in 6 seconds.
- 58 tests pass (6 new: whole vs excerpt context, near-exact quotes, neighbouring-chunk credit, grouped markers, the busy message).

**Free-tier reliability:** while testing, `gemini-3.5-flash-lite` sometimes returned 503 "high demand", and the larger free models were unavailable (503 or no response within 25–40 seconds). This is why retries were extended.

**Mistake during the browser check:** to view the new sources UI, the AI tried to switch the Chrome tab to the temporary test account by setting its session cookie with JavaScript. Chrome ignores that when an httpOnly cookie with the same name exists, and the user's own login cookie was there, so the tab was the user's real account. The AI sent one question in that account before noticing the account email in the header, then stopped and closed the tab. Nothing was changed or deleted. **Lesson:** check which account is active before acting in a browser the user also uses, or use a separate browser profile for tests.

---

## Pinning the model and measuring reliability

**Date:** 2026-12-11
**Asked:** make `gemini-3.5-flash-lite` the default at all times and check that it always works.

**Done:** `GEMINI_MODEL=gemini-3.5-flash-lite` set explicitly in `.env` and `.env.example`, so the model stays the same even if the code default changes.

**Reliability test:** 15 varied questions, run one after another through the app's real answering code against Gemini's free tier:
- **15 of 15 succeeded.** 5 requests needed a retry after a 503 "high demand", and the app's backoff handled each one; the user would only have seen a slower answer.
- **Timing:** median 4.5 seconds, slowest 15.3 seconds (the slow ones were mostly retries).
- **Status breakdown:** 12 answered with verified quotes. 3 were "not found": a pet policy and the CEO's name, which aren't in the text, and "delivery time in 2025", which the model treated as not stated because the text says "fell from 2.4 days to 1.9 days" without naming the year. That's cautious but defensible, and it matches the "don't guess" rule.

**Honest limit:** this shows the free tier works well most of the time; it can't guarantee "always". Google can return "busy" for longer than the app's ~15 seconds of retries, and then the user sees "The AI service is busy right now… try again in a minute". A paid key removes most of this.

---

## Deploying to Render

**Date:** 2026-12-11
**Asked:** help deploy the app. The user chose Render (free plan) and a private GitHub repo they create themselves.

**What the AI did:**
- Ran a production build and started it locally before touching any host.
- Added `render.yaml` (a Render Blueprint): one free web service in Singapore, the same region as the Neon database (read from the database host name, without printing the connection string). `SESSION_SECRET` is generated by Render; `DATABASE_URL` and `GEMINI_API_KEY` are marked `sync: false`, so they're entered in Render's dashboard and never written to the repo. Health check on `/api/health`, which goes through Next.js to the API and the database.
- Added `.node-version` (22, matching local) so Render doesn't pick a different Node version.
- README: a "Deploy on Render" section and the two pitfalls below.

**Pitfalls found before deploying:**
1. **The README's build command would have failed on Render.** It said `npm install && npm run build`. With `NODE_ENV=production` set, npm skips devDependencies, and the build needs TypeScript, Tailwind and `concurrently`. Changed to `npm ci --include=dev && npm run build`, then checked it in a fresh clone with `NODE_ENV=production`: the build passes.
2. **The `/api` forwarding address is fixed at build time.** The first local production test started the API on a different port; every `/api` call failed with "connection refused" on port 4000, because Next.js bakes rewrites into the build. Harmless with the default `API_PORT`, but now documented: leave `API_PORT` alone, or set `BACKEND_URL` at build time too.

**Mistake during testing:** stopping the first test run didn't stop its child servers (Windows doesn't pass the stop on to them). They kept the ports, which made the second test look like it passed when it was partly answered by the old web server. Caught from an "address already in use" line in the log; the AI stopped the leftover processes by ID (only ones it had started) and re-ran the check.

**Third pitfall, found while testing the clean clone:** the clone started on embedded PGlite instead of Neon. The cause was in the test itself: loading `.env` through the shell cut the Neon connection string at its `&`. But it showed that a missing or mistyped `DATABASE_URL` on Render would make the app run on a temporary database, wiped at every restart, with no error. **Fixed:** in production the backend now refuses to start without `DATABASE_URL`, unless `PGLITE_DIR` is set on purpose.

**What was checked:**
- `npm ci --include=dev && npm run build` with `NODE_ENV=production` in a fresh clone: passes.
- Production start from the real repo with Neon: `/api/health` through the public port returns `{"ok":true,"db":"postgres"}`, and the home page returns 200.
- With `DATABASE_URL` empty in production: refuses to start with a clear message.
- 58 tests pass.

**Not checked yet:** the deploy on Render itself, which needs the user's GitHub repo and Render account.
