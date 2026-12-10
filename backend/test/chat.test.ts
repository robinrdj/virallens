import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/db/index.js";
import { createApp } from "../src/app.js";
import { localHashEmbedder } from "../src/ai/embeddings.js";
import {
  ProviderBusyError,
  buildUserMessage,
  type Answerer,
  type ContextScope,
  type Draft,
  type Source,
  type Turn,
} from "../src/ai/answerer.js";
import { FULL_CONTEXT_CHARS, quoteAppearsIn, verifyDraft } from "../src/qa.js";
import { retrieve } from "../src/retrieval.js";
import { makePdf, signedInAgent } from "./helpers.js";

let db: Db;
const embedder = localHashEmbedder();

/** A fake model: records what it was shown and returns whatever the test scripts. */
function scriptedAnswerer(respond: (sources: Source[], question: string) => Draft) {
  const calls: { question: string; history: Turn[]; sources: Source[]; scope?: ContextScope }[] = [];
  const answerer: Answerer = {
    model: "test:scripted",
    isStandIn: false,
    async answer(question, history, sources, scope) {
      calls.push({ question, history, sources, scope });
      return { kind: "draft", draft: respond(sources, question) };
    },
  };
  return { answerer, calls };
}

beforeAll(async () => {
  db = await openDb({ pgliteDir: "memory" });
});
afterAll(async () => {
  await db.close();
});

describe("quote verification", () => {
  const passage = "| Plan | Monthly | Annual |\n| Pro | $25 | $250 |\nRefunds are allowed within 30 days.";

  it("accepts exact quotes, ignoring case, spacing and table pipes", () => {
    expect(quoteAppearsIn("Refunds are allowed within 30 days.", passage)).toBe(true);
    expect(quoteAppearsIn("refunds   ARE allowed within 30 days", passage)).toBe(true);
    expect(quoteAppearsIn("Pro $25 $250", passage)).toBe(true);
    expect(quoteAppearsIn("Pro | $25 | $250", passage)).toBe(true);
  });

  it("accepts ellipses only when every piece appears in order", () => {
    expect(quoteAppearsIn("Refunds are allowed … 30 days", passage)).toBe(true);
    expect(quoteAppearsIn("30 days ... Refunds are allowed", passage)).toBe(false);
  });

  it("rejects paraphrases, invented numbers and trivially short quotes", () => {
    expect(quoteAppearsIn("Refunds are permitted within 30 days", passage)).toBe(false);
    expect(quoteAppearsIn("Refunds are allowed within 60 days", passage)).toBe(false);
    expect(quoteAppearsIn("Pro", passage)).toBe(false);
  });

  it("forgives a dropped word in a long quote, but not a changed number", () => {
    const long = "The supplier shall deliver all goods to the main warehouse within 14 business days of the order date.";
    expect(quoteAppearsIn("The supplier shall deliver all goods to the warehouse within 14 business days of the order date", long)).toBe(true);
    expect(quoteAppearsIn("The supplier shall deliver all goods to the main warehouse within 41 business days", long)).toBe(false);
    expect(quoteAppearsIn("The buyer must collect the goods from the main warehouse within 14 days", long)).toBe(false);
  });
});

describe("verifyDraft", () => {
  const sources: Source[] = [
    { sid: "S1", id: "c1", documentId: "d1", documentTitle: "Policy", version: 2, page: 4, content: "Notice period is 30 days.", similarity: 0.9 },
    { sid: "S2", id: "c2", documentId: "d2", documentTitle: "Lease", version: 1, page: 1, content: "Rent is due monthly.", similarity: 0.5 },
  ];

  it("keeps verified citations with document, version and page", () => {
    const out = verifyDraft(
      { status: "answered", answer: "The notice period is 30 days [S1].", citations: [{ source: "S1", quote: "Notice period is 30 days" }], missing: "" },
      sources,
    );
    expect(out.status).toBe("answered");
    expect(out.citations).toEqual([expect.objectContaining({ id: "S1", documentTitle: "Policy", version: 2, page: 4 })]);
  });

  it("strips markers for fabricated quotes and unknown sources", () => {
    const out = verifyDraft(
      {
        status: "answered",
        answer: "Notice is 30 days [S1]. Rent is weekly [S2]. Also [S9].",
        citations: [
          { source: "S1", quote: "Notice period is 30 days" },
          { source: "S2", quote: "Rent is due weekly" },
          { source: "S9", quote: "anything at all here" },
        ],
        missing: "",
      },
      sources,
    );
    expect(out.citations.map((c) => c.id)).toEqual(["S1"]);
    expect(out.answer).toContain("[S1]");
    expect(out.answer).not.toContain("[S2]");
    expect(out.answer).not.toContain("[S9]");
  });

  it("withholds an answer when no citation can be verified", () => {
    const out = verifyDraft(
      { status: "answered", answer: "The notice period is 90 days [S1].", citations: [{ source: "S1", quote: "Notice period is 90 days" }], missing: "" },
      sources,
    );
    expect(out.status).toBe("unverified");
    expect(out.answer).not.toContain("90 days");
  });

  it("credits a quote found in a neighbouring part of the same document to its real page", () => {
    const out = verifyDraft(
      { status: "answered", answer: "Rent is due monthly [S1].", citations: [{ source: "S1", quote: "Rent is due monthly" }], missing: "" },
      [sources[0], { ...sources[1], documentId: "d1", page: 5 }],
    );
    expect(out.status).toBe("answered");
    expect(out.citations[0]).toMatchObject({ id: "S1", page: 5 });
  });

  it("splits grouped markers like [S1, S2] and keeps only verified ones", () => {
    const out = verifyDraft(
      {
        status: "answered",
        answer: "Notice is 30 days and rent is monthly [S1, S2].",
        citations: [{ source: "S1", quote: "Notice period is 30 days" }],
        missing: "",
      },
      sources,
    );
    expect(out.answer).toBe("Notice is 30 days and rent is monthly [S1].");
  });

  it("passes not_found through", () => {
    const out = verifyDraft({ status: "not_found", answer: "The documents don't say.", citations: [], missing: "pet policy" }, sources);
    expect(out).toMatchObject({ status: "not_found", missing: "pet policy", citations: [] });
  });
});

describe("the model sees sources as data", () => {
  it("wraps each source with id, document and page, and escapes titles", () => {
    const msg = buildUserMessage("Q?", [
      { sid: "S1", id: "c", documentId: "d", documentTitle: 'A "quoted" <title>', version: 1, page: 7, content: "Body", similarity: 1 },
    ]);
    expect(msg).toContain('<source id="S1" document="A &quot;quoted&quot; &lt;title&gt;" page="7">');
    expect(msg.trim().endsWith("Question: Q?")).toBe(true);
  });
});

describe("chat API", () => {
  it("answers with verified citations pointing at the right page", async () => {
    const { answerer, calls } = scriptedAnswerer((sources) => {
      const s = sources.find((x) => x.content.includes("Late fee"))!;
      return { status: "answered", answer: `The late fee is $50 [${s.sid}].`, citations: [{ source: s.sid, quote: "Late fee is $50" }], missing: "" };
    });
    const app = createApp({ db, embedder, answerer, rateLimit: false });
    const { agent } = await signedInAgent(app);
    await agent.post("/api/documents").attach("file", await makePdf([["Notice period is 30 days."], ["Late fee is $50."]]), "lease.pdf");

    const res = await agent.post("/api/chat").send({ question: "What is the late fee?" });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("answered");
    expect(res.body.citations[0]).toMatchObject({ documentTitle: "lease", page: 2, quote: "Late fee is $50" });
    expect(calls[0].sources.length).toBeGreaterThan(0);
  });

  it("never sends another user's text to the model", async () => {
    const { answerer, calls } = scriptedAnswerer(() => ({ status: "not_found", answer: "No.", citations: [], missing: "" }));
    const app = createApp({ db, embedder, answerer, rateLimit: false });
    const alice = await signedInAgent(app);
    const bob = await signedInAgent(app);
    await alice.agent.post("/api/documents").attach("file", Buffer.from("Alice salary is 98765 dollars."), "salary.txt");
    await bob.agent.post("/api/documents").attach("file", Buffer.from("Bob's garden notes: tomatoes."), "garden.txt");

    await bob.agent.post("/api/chat").send({ question: "What is Alice salary 98765?" });
    const seen = calls.flatMap((c) => c.sources.map((s) => s.content)).join("\n");
    expect(seen).not.toContain("98765");
    expect(calls.flatMap((c) => c.sources).every((s) => s.documentTitle === "garden")).toBe(true);
  });

  it("never retrieves text from a replaced version", async () => {
    const { agent, user } = await signedInAgent(createApp({ db, embedder, rateLimit: false }));
    const v1 = await agent.post("/api/documents").attach("file", Buffer.from("Refund window is 14 days."), "refunds.txt");
    await agent.post(`/api/documents/${v1.body.document.id}/versions`).attach("file", Buffer.from("Refund window is 30 days."), "refunds-v2.txt");
    const hits = await retrieve(db, embedder, user.id, "refund window 14 days");
    expect(hits.map((h) => h.content).join()).not.toContain("14 days");
    expect(hits[0]).toMatchObject({ version: 2 });
  });

  it("finds exact terms through keyword search", async () => {
    const { agent, user } = await signedInAgent(createApp({ db, embedder, rateLimit: false }));
    const filler = Array.from({ length: 30 }, (_, i) => `Section ${i}: general terms and conditions apply.`).join("\n\n");
    await agent.post("/api/documents").attach("file", Buffer.from(`${filler}\n\nClause 14.3(b) covers indemnity.`), "contract.txt");
    const hits = await retrieve(db, embedder, user.id, "What does clause 14.3(b) say?", 3);
    expect(hits.some((h) => h.content.includes("14.3(b)"))).toBe(true);
  });

  it("in stand-in mode returns matching passages, clearly labelled", async () => {
    const app = createApp({ db, embedder, rateLimit: false });
    const { agent } = await signedInAgent(app);
    await agent.post("/api/documents").attach("file", Buffer.from("The warranty lasts two years."), "warranty.txt");
    const res = await agent.post("/api/chat").send({ question: "How long is the warranty?" });
    expect(res.body).toMatchObject({ status: "passages", mode: "stand-in" });
    expect(res.body.answer).toMatch(/switched off/);
    expect(res.body.citations[0]).toMatchObject({ documentTitle: "warranty", page: 1 });
  });

  it("sends a small library whole, in reading order, so summaries and counts work", async () => {
    const { answerer, calls } = scriptedAnswerer(() => ({ status: "not_found", answer: "No.", citations: [], missing: "" }));
    const app = createApp({ db, embedder, answerer, rateLimit: false });
    const { agent } = await signedInAgent(app);
    const pages = Array.from({ length: 6 }, (_, i) => [`Page ${i + 1} text about topic ${i + 1}.`]);
    await agent.post("/api/documents").attach("file", await makePdf(pages), "report.pdf");
    await agent.post("/api/chat").send({ question: "Summarise this document" });
    expect(calls[0].scope).toBe("whole");
    expect(calls[0].sources.map((s) => s.page)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("sends only the best-matching passages when the library is too big to send whole", async () => {
    const { answerer, calls } = scriptedAnswerer(() => ({ status: "not_found", answer: "No.", citations: [], missing: "" }));
    const app = createApp({ db, embedder, answerer, rateLimit: false });
    const { agent } = await signedInAgent(app);
    const line = "Routine filler text that says nothing in particular, used for testing.";
    const big = Array.from({ length: Math.ceil(FULL_CONTEXT_CHARS / line.length) + 100 }, () => line).join("\n");
    await agent.post("/api/documents").attach("file", Buffer.from(`${big}\nThe secret code is ZEBRA-42.`), "big.txt");
    await agent.post("/api/chat").send({ question: "What is the secret code ZEBRA-42?" });
    expect(calls[0].scope).toBe("excerpts");
    expect(calls[0].sources.length).toBeLessThanOrEqual(12);
    expect(calls[0].sources.some((s) => s.content.includes("ZEBRA-42"))).toBe(true);
  });

  it("says clearly when the AI provider is busy", async () => {
    const busy: Answerer = {
      model: "test:busy",
      isStandIn: false,
      answer: async () => {
        throw new ProviderBusyError();
      },
    };
    const app = createApp({ db, embedder, answerer: busy, rateLimit: false });
    const { agent } = await signedInAgent(app);
    await agent.post("/api/documents").attach("file", Buffer.from("Some text here."), "busy.txt");
    const res = await agent.post("/api/chat").send({ question: "Anything?" });
    expect(res.status).toBe(503);
    expect(res.body.error).toMatch(/busy right now/);
  });

  it("tells a new user to upload first, without calling the model", async () => {
    const { answerer, calls } = scriptedAnswerer(() => ({ status: "answered", answer: "x", citations: [], missing: "" }));
    const app = createApp({ db, embedder, answerer, rateLimit: false });
    const { agent } = await signedInAgent(app);
    const res = await agent.post("/api/chat").send({ question: "Anything?" });
    expect(res.body.status).toBe("no_documents");
    expect(calls).toHaveLength(0);
  });

  it("passes recent history to the model and uses it for follow-up search", async () => {
    const { answerer, calls } = scriptedAnswerer(() => ({ status: "not_found", answer: "No.", citations: [], missing: "" }));
    const app = createApp({ db, embedder, answerer, rateLimit: false });
    const { agent } = await signedInAgent(app);
    await agent.post("/api/documents").attach("file", Buffer.from("Pro plan costs $25 a month."), "pricing.txt");
    const history = [
      { role: "user", content: "How much is the Pro plan?" },
      { role: "assistant", content: "$25 a month." },
    ];
    await agent.post("/api/chat").send({ question: "And yearly?", history });
    expect(calls[0].history).toEqual(history);
    expect(calls[0].sources[0].content).toContain("Pro plan");
  });

  it("validates input and requires login", async () => {
    const app = createApp({ db, embedder, rateLimit: false });
    const { agent } = await signedInAgent(app);
    expect((await agent.post("/api/chat").send({ question: "  " })).status).toBe(400);
    await agent.post("/api/auth/logout");
    expect((await agent.post("/api/chat").send({ question: "hi" })).status).toBe(401);
  });

  it("reports stand-in status so the UI can say so", async () => {
    const { agent } = await signedInAgent(createApp({ db, embedder, rateLimit: false }));
    const res = await agent.get("/api/status");
    expect(res.body).toEqual({ answers: "stand-in", embeddings: "stand-in" });
  });
});
