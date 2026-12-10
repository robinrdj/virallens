import type { Db } from "./db/index.js";
import type { Embedder } from "./ai/embeddings.js";
import type { Answerer, Draft, Source, Turn } from "./ai/answerer.js";
import { retrieve } from "./retrieval.js";

export type AnswerStatus =
  | "answered" // every claim backed by a verified quote
  | "partial" // answered in part; "missing" says what isn't covered
  | "not_found" // the documents don't say
  | "unverified" // the model answered but its quotes didn't match the documents: withheld
  | "passages" // stand-in mode: best-matching passages, no generated answer
  | "declined" // the model's safety system declined
  | "no_documents"; // nothing uploaded yet

export interface Citation {
  id: string;
  documentId: string;
  documentTitle: string;
  version: number;
  page: number;
  /** The exact supporting text, verified to appear in the document. */
  quote: string;
  /** The full retrieved passage, for context. */
  excerpt: string;
}

export interface Answer {
  status: AnswerStatus;
  answer: string;
  missing: string;
  citations: Citation[];
  mode: "model" | "stand-in";
}

/** Normalise text for quote matching: case, whitespace, table pipes, quote styles. */
export function normaliseForMatch(s: string): string {
  return s
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/\|/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Does the quote really appear in the passage? Ellipses may join pieces that each must appear, in order. */
export function quoteAppearsIn(quote: string, passage: string): boolean {
  const hay = normaliseForMatch(passage);
  const pieces = normaliseForMatch(quote)
    .split(/\s*(?:\.\.\.|…)\s*/)
    .map((p) => p.replace(/^["']|["']$/g, "").trim())
    .filter(Boolean);
  if (!pieces.length || pieces.join(" ").length < 8) return false;
  let from = 0;
  for (const piece of pieces) {
    const at = hay.indexOf(piece, from);
    if (at < 0) return false;
    from = at + piece.length;
  }
  return true;
}

/**
 * Check the model's draft against the sources it was given.
 * A citation survives only if its source id was provided AND its quote is
 * found word for word in that source. Markers for anything else are removed.
 * An answer with no surviving citation is withheld.
 */
export function verifyDraft(draft: Draft, sources: Source[]): Answer {
  const bySid = new Map(sources.map((s) => [s.sid, s]));
  const verified = new Map<string, Citation>();
  for (const c of draft.citations) {
    const src = bySid.get(c.source.trim());
    if (!src || verified.has(src.sid) || !quoteAppearsIn(c.quote, src.content)) continue;
    verified.set(src.sid, {
      id: src.sid,
      documentId: src.documentId,
      documentTitle: src.documentTitle,
      version: src.version,
      page: src.page,
      quote: c.quote.trim(),
      excerpt: src.content,
    });
  }

  // Drop markers that point at nothing verified.
  const answer = draft.answer
    .replace(/\[(S\d+)\]/g, (m, sid: string) => (verified.has(sid) ? m : ""))
    .replace(/[ \t]+([.,;:])/g, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .trim();

  if (draft.status === "not_found") {
    return { status: "not_found", answer, missing: draft.missing, citations: [], mode: "model" };
  }
  if (verified.size === 0) {
    return {
      status: "unverified",
      answer:
        "I found passages that may be related, but I couldn't check an answer against your documents, so I'm not showing one. The closest passages are below.",
      missing: "",
      citations: sources.slice(0, 3).map((s) => passageCitation(s)),
      mode: "model",
    };
  }
  // Order citations as they first appear in the answer.
  const order = [...answer.matchAll(/\[(S\d+)\]/g)].map((m) => m[1]);
  const citations = [...verified.values()].sort((a, b) => {
    const ia = order.indexOf(a.id);
    const ib = order.indexOf(b.id);
    return (ia < 0 ? 1e9 : ia) - (ib < 0 ? 1e9 : ib);
  });
  return { status: draft.status, answer, missing: draft.missing, citations, mode: "model" };
}

function passageCitation(s: Source): Citation {
  const firstLine = s.content.split("\n").find((l) => l.trim()) ?? "";
  return {
    id: s.sid,
    documentId: s.documentId,
    documentTitle: s.documentTitle,
    version: s.version,
    page: s.page,
    quote: firstLine.length > 200 ? `${firstLine.slice(0, 200)}…` : firstLine,
    excerpt: s.content,
  };
}

/** Retrieval query: the question, plus the previous question for follow-ups like "and for Pro?". */
function searchQuery(question: string, history: Turn[]): string {
  const lastUser = [...history].reverse().find((t) => t.role === "user");
  return lastUser ? `${lastUser.content}\n${question}` : question;
}

export async function answerQuestion(
  db: Db,
  embedder: Embedder,
  answerer: Answerer,
  userId: string,
  question: string,
  history: Turn[],
): Promise<Answer> {
  const mode = answerer.isStandIn ? "stand-in" : "model";
  const [{ count }] = await db.query<{ count: number }>(
    "SELECT count(*)::int AS count FROM chunks WHERE user_id = $1",
    [userId],
  );
  if (!count) {
    return {
      status: "no_documents",
      answer: "You haven't uploaded any documents yet. Upload one and ask again.",
      missing: "",
      citations: [],
      mode,
    };
  }

  const chunks = await retrieve(db, embedder, userId, searchQuery(question, history));
  const sources: Source[] = chunks.map((c, i) => ({ ...c, sid: `S${i + 1}` }));
  if (!sources.length) {
    return {
      status: "not_found",
      answer: "I couldn't find anything in your documents about that.",
      missing: "",
      citations: [],
      mode,
    };
  }

  const outcome = await answerer.answer(question, history, sources);
  if (outcome.kind === "passages") {
    return {
      status: "passages",
      answer:
        "AI answers are switched off on this server (no API key yet). These are the passages from your documents that best match your question.",
      missing: "",
      citations: sources.slice(0, 4).map(passageCitation),
      mode,
    };
  }
  if (outcome.kind === "declined") {
    return {
      status: "declined",
      answer: "This question couldn't be answered. Try rephrasing it.",
      missing: "",
      citations: [],
      mode,
    };
  }
  return verifyDraft(outcome.draft, sources);
}
