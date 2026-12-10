import express, { type ErrorRequestHandler } from "express";
import cookieParser from "cookie-parser";
import type { Db } from "./db/index.js";
import { config } from "./config.js";
import { authRouter } from "./routes/auth.js";
import { documentsRouter } from "./routes/documents.js";

export interface AppDeps {
  db: Db;
  /** Set false in tests so repeated logins aren't throttled. */
  rateLimit?: boolean;
}

/** Build the Express app. Dependencies are passed in so tests can use their own database. */
export function createApp(deps: AppDeps) {
  const app = express();
  app.disable("x-powered-by");
  // Behind the Next.js server (and a host's proxy in production).
  if (config.isProd) app.set("trust proxy", 1);
  app.use(express.json({ limit: "100kb" }));
  app.use(cookieParser());

  app.get("/api/health", async (_req, res) => {
    await deps.db.query("SELECT 1");
    res.json({ ok: true, db: deps.db.kind });
  });

  app.use("/api/auth", authRouter(deps.db, { rateLimit: deps.rateLimit }));
  app.use("/api/documents", documentsRouter(deps.db));

  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "Not found" });
  });

  const onError: ErrorRequestHandler = (err, _req, res, _next) => {
    const status = typeof err?.status === "number" ? err.status : 500;
    // Never leak internals (or document text) in 5xx responses.
    if (status >= 500) console.error(err);
    const message = status < 500 && err?.message ? err.message : "Something went wrong.";
    res.status(status).json({ error: message });
  };
  app.use(onError);

  return app;
}
