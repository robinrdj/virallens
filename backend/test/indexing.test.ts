import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/db/index.js";
import { createApp } from "../src/app.js";
import { localHashEmbedder, type Embedder } from "../src/ai/embeddings.js";
import { chunkPages } from "../src/ingest/chunk.js";
import { reembedStaleChunks } from "../src/documents.js";
import { makePdf, signedInAgent } from "./helpers.js";

let db: Db;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  db = await openDb({ pgliteDir: "memory" });
  app = createApp({ db, embedder: localHashEmbedder(), rateLimit: false });
});
afterAll(async () => {
  await db.close();
});

describe("chunking", () => {
  it("never lets a chunk span two pages", () => {
    const chunks = chunkPages([
      { page: 1, text: "Page one text." },
      { page: 2, text: "Page two text." },
    ]);
    expect(chunks.map((c) => [c.page, c.content])).toEqual([
      [1, "Page one text."],
      [2, "Page two text."],
    ]);
  });

  it("repeats the table header when a table continues into the next chunk", () => {
    const rows = Array.from({ length: 40 }, (_, i) => `| Plan ${i} | $${i}0 | $${i}00 |`);
    const text = ["Pricing", "| Plan | Monthly | Annual |", ...rows].join("\n");
    const chunks = chunkPages([{ page: 3, text }], { targetChars: 300, overlapChars: 0 });
    expect(chunks.length).toBeGreaterThan(2);
    for (const c of chunks.slice(1)) expect(c.content.startsWith("| Plan | Monthly | Annual |")).toBe(true);
    // No row is cut in half.
    for (const c of chunks) for (const line of c.content.split("\n").slice(1)) expect(line).toMatch(/^\| .* \|$/);
  });

  it("splits a very long single line at word boundaries", () => {
    const text = "word ".repeat(1000).trim();
    const chunks = chunkPages([{ page: 1, text }], { targetChars: 500, overlapChars: 0 });
    expect(chunks.length).toBeGreaterThan(5);
    for (const c of chunks) {
      expect(c.content.length).toBeLessThanOrEqual(500);
      expect(c.content).not.toMatch(/^\S*wor$|^ord/);
    }
  });
});

async function chunkTexts(documentId: string) {
  return (
    await db.query<{ content: string }>("SELECT content FROM chunks WHERE document_id = $1", [documentId])
  ).map((r) => r.content);
}

describe("indexing and versions", () => {
  it("stores chunks with page numbers, owner and embedding model", async () => {
    const { agent, user } = await signedInAgent(app);
    const pdf = await makePdf([["Notice period is 30 days."], ["Late fee is $50."]]);
    const up = await agent.post("/api/documents").attach("file", pdf, "lease.pdf");
    expect(up.status).toBe(201);
    expect(up.body.document.chunkCount).toBe(2);
    const rows = await db.query<{ page: number; user_id: string; embedding_model: string }>(
      "SELECT page, user_id, embedding_model FROM chunks WHERE document_id = $1 ORDER BY page",
      [up.body.document.id],
    );
    expect(rows.map((r) => r.page)).toEqual([1, 2]);
    expect(rows.every((r) => r.user_id === user.id && r.embedding_model === "local:hash-v1")).toBe(true);
  });

  it("accepts a partly scanned PDF but reports the pages it couldn't read", async () => {
    const { agent } = await signedInAgent(app);
    const pdf = await makePdf([["Readable first page."], [], ["Readable third page."]]);
    const up = await agent.post("/api/documents").attach("file", pdf, "mixed.pdf");
    expect(up.status).toBe(201);
    expect(up.body.document).toMatchObject({ pageCount: 3, emptyPages: [2], chunkCount: 2 });
  });

  it("a new version replaces the old one's text completely", async () => {
    const { agent } = await signedInAgent(app);
    const v1 = await agent.post("/api/documents").attach("file", Buffer.from("Refund window: 14 days."), "policy.txt");
    const id = v1.body.document.id;

    const v2 = await agent
      .post(`/api/documents/${id}/versions`)
      .attach("file", Buffer.from("Refund window: 30 days."), "policy-2025.txt");
    expect(v2.status).toBe(201);
    expect(v2.body.document).toMatchObject({ version: 2, filename: "policy-2025.txt", title: "policy" });

    const texts = await chunkTexts(id);
    expect(texts.join("\n")).toContain("30 days");
    expect(texts.join("\n")).not.toContain("14 days");

    const history = await agent.get(`/api/documents/${id}/versions`);
    expect(history.body.versions.map((v: { version: number; isCurrent: boolean }) => [v.version, v.isCurrent])).toEqual([
      [2, true],
      [1, false],
    ]);
  });

  it("rejects a version identical to the current one", async () => {
    const { agent } = await signedInAgent(app);
    const v1 = await agent.post("/api/documents").attach("file", Buffer.from("same"), "a.txt");
    const res = await agent.post(`/api/documents/${v1.body.document.id}/versions`).attach("file", Buffer.from("same"), "a.txt");
    expect(res.status).toBe(409);
  });

  it("steers a same-named upload to 'New version' instead of creating a duplicate", async () => {
    const { agent } = await signedInAgent(app);
    await agent.post("/api/documents").attach("file", Buffer.from("old"), "Handbook.txt");
    const res = await agent.post("/api/documents").attach("file", Buffer.from("new"), "handbook.txt");
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/New version/);
    const same = await agent.post("/api/documents").attach("file", Buffer.from("old"), "copy.txt");
    expect(same.status).toBe(409);
    expect(same.body.error).toMatch(/exact file/);
  });

  it("won't let another user add a version to your document", async () => {
    const alice = await signedInAgent(app);
    const bob = await signedInAgent(app);
    const up = await alice.agent.post("/api/documents").attach("file", Buffer.from("alice data"), "x.txt");
    const res = await bob.agent
      .post(`/api/documents/${up.body.document.id}/versions`)
      .attach("file", Buffer.from("bob overwrite"), "x.txt");
    expect(res.status).toBe(404);
    expect((await chunkTexts(up.body.document.id)).join()).toContain("alice data");
  });

  it("a failed embedding leaves nothing behind", async () => {
    const failing: Embedder = {
      model: "broken",
      isStandIn: true,
      embed: async () => {
        throw new Error("provider down");
      },
    };
    const brokenApp = createApp({ db, embedder: failing, rateLimit: false });
    const { agent, user } = await signedInAgent(brokenApp);
    const res = await agent.post("/api/documents").attach("file", Buffer.from("text"), "t.txt");
    expect(res.status).toBe(502);
    expect(res.body.error).toMatch(/couldn't be indexed/);
    expect(await db.query("SELECT 1 FROM documents WHERE user_id = $1", [user.id])).toHaveLength(0);
  });

  it("deleting a document deletes its chunks", async () => {
    const { agent } = await signedInAgent(app);
    const up = await agent.post("/api/documents").attach("file", Buffer.from("delete me"), "d.txt");
    await agent.delete(`/api/documents/${up.body.document.id}`);
    expect(await chunkTexts(up.body.document.id)).toHaveLength(0);
  });

  it("deleting the account deletes every document, version and chunk", async () => {
    const { agent, user } = await signedInAgent(app);
    const up = await agent.post("/api/documents").attach("file", Buffer.from("v1 text"), "acct.txt");
    await agent.post(`/api/documents/${up.body.document.id}/versions`).attach("file", Buffer.from("v2 text"), "acct.txt");
    expect((await agent.delete("/api/auth/account")).status).toBe(200);
    for (const table of ["documents", "document_versions", "chunks", "sessions"]) {
      expect(await db.query(`SELECT 1 FROM ${table} WHERE user_id = $1`, [user.id])).toHaveLength(0);
    }
  });

  it("re-embeds chunks when the embedding model changes", async () => {
    const { agent } = await signedInAgent(app);
    await agent.post("/api/documents").attach("file", Buffer.from("switch models"), "m.txt");
    const next: Embedder = { ...localHashEmbedder(), model: "test:next-model" };
    const updated = await reembedStaleChunks(db, next);
    expect(updated).toBeGreaterThan(0);
    const stale = await db.query("SELECT 1 FROM chunks WHERE embedding_model <> 'test:next-model'");
    expect(stale).toHaveLength(0);
    // Put everything back for other tests.
    await reembedStaleChunks(db, localHashEmbedder());
  });
});
