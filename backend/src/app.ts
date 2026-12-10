import express, { type ErrorRequestHandler } from "express";
import type { Db } from "./db/index.js";

export interface AppDeps {
  db: Db;
}

/** Build the Express app. Dependencies are passed in so tests can use their own database. */
export function createApp(deps: AppDeps) {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "100kb" }));

  app.get("/api/health", async (_req, res) => {
    await deps.db.query("SELECT 1");
    res.json({ ok: true, db: deps.db.kind });
  });

  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "Not found" });
  });

  const onError: ErrorRequestHandler = (err, _req, res, _next) => {
    // Never leak internals (or document text) in error responses.
    console.error(err);
    const status = typeof err?.status === "number" ? err.status : 500;
    const message = status < 500 && err?.expose !== false && err?.message ? err.message : "Something went wrong";
    res.status(status).json({ error: message });
  };
  app.use(onError);

  return app;
}
