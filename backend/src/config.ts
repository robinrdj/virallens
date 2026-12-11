import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { z } from "zod";

// The .env file lives at the repo root, one level above backend/.
const here = path.dirname(fileURLToPath(import.meta.url));
// Tests never load .env, so they can't touch a real database or call paid APIs.
if (!process.env.VITEST) dotenv.config({ path: path.resolve(here, "../../.env"), quiet: true });

// Treat "KEY=" (empty, as copied from .env.example) the same as not set.
for (const [k, v] of Object.entries(process.env)) {
  if (v !== undefined && v.trim() === "") delete process.env[k];
}

/** Treat empty strings and obvious placeholders as "not set". */
function realValue(v: string | undefined): string | undefined {
  if (!v) return undefined;
  const t = v.trim();
  if (!t || t.startsWith("replace-") || t.includes("user:password@")) return undefined;
  return t;
}

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  // Not PORT: hosts set PORT for the public web process (Next.js), and the API
  // must not grab it. The API listens privately; Next.js forwards /api to it.
  API_PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z.string().optional(),
  SESSION_SECRET: z.string().optional(),
  ANTHROPIC_API_KEY: z.string().optional(),
  EMBEDDING_API_KEY: z.string().optional(),
  // Empty means "pick from whichever keys are set".
  AI_PROVIDER: z.enum(["gemini", "anthropic", ""]).optional(),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string().optional(),
  EMBEDDING_PROVIDER: z.enum(["gemini", "voyage", "openai", "local", ""]).optional(),
  EMBEDDING_MODEL: z.string().optional(),
  EMBEDDING_BASE_URL: z.string().url().optional(),
  ANTHROPIC_MODEL: z.string().optional(),
  PGLITE_DIR: z.string().optional(),
});

const env = schema.parse(process.env);

const isProd = env.NODE_ENV === "production";
const sessionSecret = realValue(env.SESSION_SECRET);
if (isProd && !sessionSecret) {
  throw new Error("SESSION_SECRET must be set in production.");
}
// Without this, a missing or mistyped DATABASE_URL on a host would quietly fall
// back to embedded PGlite on the host's temporary disk, losing every account and
// document at the next restart. Setting PGLITE_DIR is an explicit opt-in.
if (isProd && !realValue(env.DATABASE_URL) && !env.PGLITE_DIR) {
  throw new Error("DATABASE_URL must be set in production (or set PGLITE_DIR to use embedded PGlite on purpose).");
}

export const config = {
  env: env.NODE_ENV,
  isProd,
  port: env.API_PORT,
  /** Postgres URL (e.g. Neon). When missing, the app uses embedded PGlite. */
  databaseUrl: realValue(env.DATABASE_URL),
  /** Where embedded PGlite keeps its data. "memory" means in-memory (tests). */
  pgliteDir: env.PGLITE_DIR ?? path.resolve(here, "../.data/pglite"),
  sessionSecret: sessionSecret ?? "dev-only-insecure-secret-change-me",
  anthropicApiKey: realValue(env.ANTHROPIC_API_KEY),
  embeddingApiKey: realValue(env.EMBEDDING_API_KEY),
  aiProvider: env.AI_PROVIDER || undefined,
  geminiApiKey: realValue(env.GEMINI_API_KEY),
  geminiModel: realValue(env.GEMINI_MODEL),
  embeddingProvider: env.EMBEDDING_PROVIDER || undefined,
  embeddingModel: realValue(env.EMBEDDING_MODEL),
  embeddingBaseUrl: realValue(env.EMBEDDING_BASE_URL),
  anthropicModel: realValue(env.ANTHROPIC_MODEL),
};
