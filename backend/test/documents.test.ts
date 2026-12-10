import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/db/index.js";
import { createApp } from "../src/app.js";
import { localHashEmbedder } from "../src/ai/embeddings.js";
import { extractPages, layoutPage } from "../src/ingest/extract.js";
import { makeBlankPdf, makePdf, signedInAgent } from "./helpers.js";

let db: Db;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  db = await openDb({ pgliteDir: "memory" });
  app = createApp({ db, embedder: localHashEmbedder(), rateLimit: false });
});
afterAll(async () => {
  await db.close();
});

describe("PDF extraction", () => {
  it("keeps page numbers and turns aligned columns into table rows", async () => {
    const pdf = await makePdf([
      ["Fee schedule", ["Plan", "Monthly", "Annual"], ["Basic", "$10", "$100"], ["Pro", "$25", "$250"]],
      ["Second page text"],
    ]);
    const pages = await extractPages("pdf", pdf);
    expect(pages.map((p) => p.page)).toEqual([1, 2]);
    expect(pages[0].text).toContain("Fee schedule");
    expect(pages[0].text).toContain("| Plan | Monthly | Annual |");
    expect(pages[0].text).toContain("| Pro | $25 | $250 |");
    expect(pages[1].text).toBe("Second page text");
  });

  it("does not split ordinary words into columns", () => {
    const text = layoutPage([
      { str: "Hello", x: 50, y: 700, w: 26, h: 11 },
      { str: "world", x: 79, y: 700, w: 27, h: 11 },
    ]);
    expect(text).toBe("Hello world");
  });
});

describe("documents API", () => {
  it("uploads a PDF and lists it", async () => {
    const { agent } = await signedInAgent(app);
    const pdf = await makePdf([["Refunds are allowed within 30 days."]]);
    const up = await agent.post("/api/documents").attach("file", pdf, "Refund Policy.pdf");
    expect(up.status).toBe(201);
    expect(up.body.document).toMatchObject({ title: "Refund Policy", version: 1, pageCount: 1 });

    const list = await agent.get("/api/documents");
    expect(list.body.documents).toHaveLength(1);
    expect(list.body.documents[0].filename).toBe("Refund Policy.pdf");
  });

  it("accepts plain text and markdown", async () => {
    const { agent } = await signedInAgent(app);
    const res = await agent.post("/api/documents").attach("file", Buffer.from("# Notes\nHello"), "notes.md");
    expect(res.status).toBe(201);
  });

  it("rejects unsupported and binary files", async () => {
    const { agent } = await signedInAgent(app);
    const docx = await agent.post("/api/documents").attach("file", Buffer.from("PK\u0003\u0004..."), "a.docx");
    expect(docx.status).toBe(415);
    const fakeTxt = await agent.post("/api/documents").attach("file", Buffer.from([0, 1, 2, 3]), "a.txt");
    expect(fakeTxt.status).toBe(415);
  });

  it("rejects a PDF with no text (scan) with a clear message", async () => {
    const { agent } = await signedInAgent(app);
    const res = await agent.post("/api/documents").attach("file", await makeBlankPdf(), "scan.pdf");
    expect(res.status).toBe(422);
    expect(res.body.error).toMatch(/OCR/);
  });

  it("rejects a damaged PDF", async () => {
    const { agent } = await signedInAgent(app);
    const res = await agent.post("/api/documents").attach("file", Buffer.from("%PDF-1.7 garbage"), "bad.pdf");
    expect(res.status).toBe(422);
  });

  it("requires login", async () => {
    const { agent } = await signedInAgent(app);
    await agent.post("/api/auth/logout");
    expect((await agent.get("/api/documents")).status).toBe(401);
  });

  it("never shows or deletes another user's document", async () => {
    const alice = await signedInAgent(app);
    const bob = await signedInAgent(app);
    const up = await alice.agent
      .post("/api/documents")
      .attach("file", Buffer.from("Alice's secret salary data"), "secret.txt");
    const id = up.body.document.id;

    expect((await bob.agent.get("/api/documents")).body.documents).toHaveLength(0);
    const del = await bob.agent.delete(`/api/documents/${id}`);
    expect(del.status).toBe(404);
    expect((await alice.agent.get("/api/documents")).body.documents).toHaveLength(1);
  });

  it("deletes a document and all its versions", async () => {
    const { agent } = await signedInAgent(app);
    const up = await agent.post("/api/documents").attach("file", Buffer.from("temporary"), "temp.txt");
    const id = up.body.document.id;
    expect((await agent.delete(`/api/documents/${id}`)).status).toBe(200);
    expect(await db.query("SELECT 1 FROM documents WHERE id = $1", [id])).toHaveLength(0);
    expect(await db.query("SELECT 1 FROM document_versions WHERE document_id = $1", [id])).toHaveLength(0);
    expect((await agent.delete(`/api/documents/${id}`)).status).toBe(404);
  });

  it("returns 404 (not 500) for a malformed id", async () => {
    const { agent } = await signedInAgent(app);
    expect((await agent.delete("/api/documents/not-a-uuid")).status).toBe(404);
  });
});
