import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { openDb, type Db } from "../src/db/index.js";
import { createApp } from "../src/app.js";
import { localHashEmbedder } from "../src/ai/embeddings.js";

let db: Db;

beforeAll(async () => {
  db = await openDb({ pgliteDir: "memory" });
});
afterAll(async () => {
  await db.close();
});

describe("health", () => {
  it("reports ok and which database is in use", async () => {
    const res = await request(createApp({ db, embedder: localHashEmbedder() })).get("/api/health");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, db: "pglite" });
  });

  it("has pgvector available", async () => {
    const rows = await db.query<{ d: number }>("SELECT '[1,0]'::vector <=> '[0,1]'::vector AS d");
    expect(Number(rows[0].d)).toBeCloseTo(1);
  });

  it("returns JSON 404 for unknown API routes", async () => {
    const res = await request(createApp({ db, embedder: localHashEmbedder() })).get("/api/nope");
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("Not found");
  });
});
