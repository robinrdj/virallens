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

## Planned stages (not yet started)

2. Backend skeleton: Express in TypeScript, config, database connection, health check.
3. Frontend skeleton: Next.js and Tailwind, layout, pages.
4. Accounts: sign up, log in, log out, per-user session.
5. Upload and document list: PDF and text upload, text extraction, list, delete.
6. Indexing and versions: chunking, embeddings, replace-on-new-version, full delete.
7. Questions and cited answers: scoped search, grounded answers, "not found" rule, source links.
8. Hardening and ship: privacy tests, real-document checks, deploy, final docs.
