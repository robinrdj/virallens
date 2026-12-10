import type { Db } from "./db/index.js";
import type { Embedder } from "./ai/embeddings.js";
import type { Answerer, ContextScope, Draft, Source, Turn } from "./ai/answerer.js";
import { retrieve, type RetrievedChunk } from "./retrieval.js";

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

const words = (s: string) =>
  normaliseForMatch(s)
    .split(" ")
    .map((w) => w.replace(/^[^\p{L}\p{N}$£€%]+|[^\p{L}\p{N}$£€%]+$/gu, ""))
    .filter(Boolean);

/** Number of words of a that appear in b in the same order (longest common subsequence). */
function wordsInOrder(a: string[], b: string[]): number {
  let prev = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const cur = new Array(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j++) {
      cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    }
    prev = cur;
  }
  return prev[b.length];
}

const hasDigit = (w: string) => /\d/.test(w);

/**
 * Near-exact match: some stretch of the passage, about as long as the quote,
 * contains at least 85% of the quote's words in order, and contains every
 * number in the quote exactly. Forgives a dropped or extra word; rejects
 * paraphrases and changed figures.
 */
function nearExact(q: string[], passage: string[]): boolean {
  const need = Math.ceil(q.length * 0.85);
  const numbers = q.filter(hasDigit);
  const span = q.length + 3;
  for (let start = 0; start + Math.min(span, passage.length) <= passage.length; start++) {
    const window = passage.slice(start, start + span);
    if (!numbers.every((n) => window.includes(n))) continue;
    if (wordsInOrder(q, window) >= need) return true;
  }
  return false;
}

/**
 * Does the quote really appear in the passage?
 * - Exact match after normalising case, spacing, quote marks and table pipes.
 * - Ellipses may join pieces; each must appear exactly, in order.
 * - Otherwise, for quotes of 5+ words, a near-exact match (see nearExact).
 */
export function quoteAppearsIn(quote: string, passage: string): boolean {
  const hay = normaliseForMatch(passage);
  const pieces = normaliseForMatch(quote)
    .split(/\s*(?:\.\.\.|…)\s*/)
    .map((p) => p.replace(/^["']|["']$/g, "").trim())
    .filter(Boolean);
  if (!pieces.length || pieces.join(" ").length < 8) return false;

  let from = 0;
  let exact = true;
  for (const piece of pieces) {
    const at = hay.indexOf(piece, from);
    if (at < 0) {
      exact = false;
      break;
    }
    from = at + piece.length;
  }
  if (exact) return true;
  if (pieces.length > 1) return false;

  const q = words(quote);
  if (q.length < 5) return false;
  return nearExact(q, words(passage));
}

/**
 * Check the model's draft against the sources it was given.
 * A citation survives only if its source id was provided AND its quote is
 * found word for word in that source. Markers for anything else are removed.
 * An answer with no surviving citation is withheld.
 */
export function verifyDraft(draft: Draft, sources: Source[], related: Source[] = sources): Answer {
  const bySid = new Map(sources.map((s) => [s.sid, s]));
  const verified = new Map<string, Citation>();
  let failed = 0;
  for (const c of draft.citations) {
    const claimed = bySid.get(c.source.trim());
    if (!claimed || verified.has(claimed.sid)) continue;
    // Neighbouring chunks overlap, so a quote near a boundary can sit in the next
    // chunk of the same document. Accept it there, but cite where it really is.
    const found = quoteAppearsIn(c.quote, claimed.content)
      ? claimed
      : sources.find((s) => s.documentId === claimed.documentId && quoteAppearsIn(c.quote, s.content));
    if (!found) {
      failed++;
      continue;
    }
    verified.set(claimed.sid, {
      id: claimed.sid,
      documentId: found.documentId,
      documentTitle: found.documentTitle,
      version: found.version,
      page: found.page,
      quote: c.quote.trim(),
      excerpt: found.content,
    });
  }
  // Counts only: never log document text.
  if (failed) console.warn(`[verify] ${failed} of ${draft.citations.length} citations failed the quote check`);

  // Drop markers that point at nothing verified. Grouped markers like
  // "[S3, S4]" are split into "[S3][S4]" first.
  const answer = draft.answer
    .replace(/\[\s*(S\d+(?:\s*[,;]\s*S\d+)+)\s*\]/g, (_m, group: string) =>
      group
        .split(/\s*[,;]\s*/)
        .map((sid) => `[${sid}]`)
        .join(""),
    )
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
        "I couldn't back up an answer with exact quotes from your documents, so I'm not showing one. Try a more specific question. These parts of your documents look most related:",
      missing: "",
      citations: related.slice(0, 3).map((s) => passageCitation(s)),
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

/** A related-passage card: a readable snippet (not just a heading line) plus the full text. */
function passageCitation(s: Source): Citation {
  const flat = s.content.replace(/\|/g, " ").replace(/\s+/g, " ").trim();
  return {
    id: s.sid,
    documentId: s.documentId,
    documentTitle: s.documentTitle,
    version: s.version,
    page: s.page,
    quote: flat.length > 220 ? `${flat.slice(0, 220).replace(/\s\S*$/, "")}…` : flat,
    excerpt: s.content,
  };
}

/**
 * Up to this many characters (about 40,000 tokens) of a user's documents are
 * sent to the model whole, so summaries, overviews and "how many…" questions
 * see everything. Above it, only the best-matching passages are sent.
 */
export const FULL_CONTEXT_CHARS = 160_000;
const RETRIEVED_PASSAGES = 12;

/** Every current chunk the user owns, in reading order, if they fit the budget. */
async function wholeLibrary(db: Db, userId: string): Promise<RetrievedChunk[] | null> {
  const [{ total }] = await db.query<{ total: number }>(
    `SELECT coalesce(sum(length(c.content)), 0)::int AS total
       FROM chunks c JOIN document_versions v ON v.id = c.version_id AND v.is_current
      WHERE c.user_id = $1`,
    [userId],
  );
  if (total > FULL_CONTEXT_CHARS) return null;
  return db.query<RetrievedChunk>(
    `SELECT c.id, c.document_id AS "documentId", d.title AS "documentTitle", v.version,
            c.page, c.content, NULL::float AS similarity
       FROM chunks c
       JOIN documents d ON d.id = c.document_id
       JOIN document_versions v ON v.id = c.version_id AND v.is_current
      WHERE c.user_id = $1
      ORDER BY d.title, d.id, c.chunk_index`,
    [userId],
  );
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

  // Search always runs: it ranks the "related passages" shown when there's no answer.
  const ranked = await retrieve(db, embedder, userId, searchQuery(question, history), RETRIEVED_PASSAGES);
  const whole = await wholeLibrary(db, userId);
  const scope: ContextScope = whole ? "whole" : "excerpts";
  const sources: Source[] = (whole ?? ranked).map((c, i) => ({ ...c, sid: `S${i + 1}` }));
  const sidById = new Map(sources.map((s) => [s.id, s.sid]));
  const related: Source[] = ranked
    .filter((c) => sidById.has(c.id))
    .map((c) => ({ ...c, sid: sidById.get(c.id)! }));
  if (!sources.length) {
    return {
      status: "not_found",
      answer: "I couldn't find anything in your documents about that.",
      missing: "",
      citations: [],
      mode,
    };
  }

  const outcome = await answerer.answer(question, history, sources, scope);
  if (outcome.kind === "passages") {
    return {
      status: "passages",
      answer:
        "AI answers are switched off on this server (no API key yet). These are the parts of your documents that best match your question.",
      missing: "",
      citations: related.slice(0, 4).map(passageCitation),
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
  return verifyDraft(outcome.draft, sources, related);
}
