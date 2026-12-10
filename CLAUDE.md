# CLAUDE.md: rules for AI work on ViralLens

## What we're building
A web app where signed-up users upload their own documents (PDF and text) and ask questions in plain language. Every answer must cite the document and page it came from. If the documents don't contain the answer, the app says so instead of guessing.

## Non-negotiable product rules
1. **Privacy:** every database query on documents or chunks must filter by the logged-in user's ID. Never trust a client-supplied user ID.
2. **Versions:** only the current version of a document is searchable. Old versions must never appear in answers.
3. **Delete means delete:** removing a document deletes its file, its chunks and its embeddings.
4. **Grounded answers only:** the model answers only from retrieved text, cites chunk and page, and returns "not found" when retrieval is weak.
5. **Secrets:** API keys live only in `.env`. Never write a real key into code, docs, tests or commit messages.

## Stack (fixed by the brief)
- Frontend: Next.js and Tailwind CSS, TypeScript, in `frontend/`.
- Backend: Express, TypeScript, in `backend/`.
- Database: Postgres with pgvector.

## How we work
- Build in the stages listed in `AI_USAGE_LOG.md`. Commit after each stage.
- Each commit message ends with a Co-Authored-By line naming the Claude model in use, e.g. `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` (Stage 1 was made with Haiku 5.5).
- Local dev and tests use embedded PGlite (real Postgres in WASM, with pgvector) when `DATABASE_URL` is not set. Production uses Neon. Write plain SQL that runs on both.
- Keep changes small and explain each one in plain words.
- Before claiming something works, run it. Say what was tested and what wasn't.
- External AI providers (Claude, embeddings) sit behind an interface. Until real keys are supplied, use a stand-in and label it clearly in code and docs.
- Log any place the AI was wrong in `AI_USAGE_LOG.md` as it happens, with how it was caught. This feeds `AI_SETUP.md`.

## Do not
- Do not add features outside the stage plan without asking.
- Do not add Word or Excel support, OCR, or document sharing between users in this version.
- Do not commit `.env`, uploaded files, or `node_modules`.
