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

## Planned stages (not yet started)

5. Upload and document list: PDF and text upload, text extraction, list, delete.
6. Indexing and versions: chunking, embeddings, replace-on-new-version, full delete.
7. Questions and cited answers: scoped search, grounded answers, "not found" rule, source links.
8. Hardening and ship: privacy tests, real-document checks, deploy, final docs.
