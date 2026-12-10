import type { Db } from "./db/index.js";
import { toVectorLiteral, tokenize, type Embedder } from "./ai/embeddings.js";

export interface RetrievedChunk {
  id: string;
  documentId: string;
  documentTitle: string;
  version: number;
  page: number;
  content: string;
  /** Cosine similarity of the question to this chunk (0..1), or null if it came from keyword search only. */
  similarity: number | null;
}

const CANDIDATES = 20;
const RRF_K = 60;

/**
 * Hybrid search over ONE user's current documents.
 *
 * - Meaning (vector) search finds passages that say the same thing in other words.
 * - Keyword (full-text) search catches exact terms embeddings can blur: clause
 *   numbers, product codes, names, figures in tables.
 * - The two ranked lists are merged with reciprocal rank fusion.
 *
 * Both queries filter on user_id AND join the current version, so another
 * user's documents and superseded versions can't be returned even if a bug
 * elsewhere left stale rows behind.
 */
export async function retrieve(
  db: Db,
  embedder: Embedder,
  userId: string,
  query: string,
  limit = 8,
): Promise<RetrievedChunk[]> {
  const [queryVector] = await embedder.embed([query], "query");
  const vec = toVectorLiteral(queryVector);

  const vectorHits = await db.query<{ id: string; sim: number }>(
    `SELECT c.id, 1 - (c.embedding <=> $2::vector) AS sim
       FROM chunks c
       JOIN document_versions v ON v.id = c.version_id AND v.is_current
      WHERE c.user_id = $1 AND c.embedding_model = $3
      ORDER BY c.embedding <=> $2::vector
      LIMIT ${CANDIDATES}`,
    [userId, vec, embedder.model],
  );

  // OR the question's words together; ranking rewards chunks that match more of them.
  const terms = [...new Set(tokenize(query).map((t) => t.replace(/[^\p{L}\p{N}]/gu, "")).filter((t) => t.length > 1))];
  const keywordHits = terms.length
    ? await db.query<{ id: string }>(
        `SELECT c.id
           FROM chunks c
           JOIN document_versions v ON v.id = c.version_id AND v.is_current,
                to_tsquery('english', $2) q
          WHERE c.user_id = $1 AND c.tsv @@ q
          ORDER BY ts_rank_cd(c.tsv, q) DESC
          LIMIT ${CANDIDATES}`,
        [userId, terms.join(" | ")],
      )
    : [];

  const scores = new Map<string, number>();
  const sims = new Map<string, number>();
  vectorHits.forEach((h, rank) => {
    scores.set(h.id, (scores.get(h.id) ?? 0) + 1 / (RRF_K + rank + 1));
    sims.set(h.id, Number(h.sim));
  });
  keywordHits.forEach((h, rank) => scores.set(h.id, (scores.get(h.id) ?? 0) + 1 / (RRF_K + rank + 1)));

  const top = [...scores.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([id]) => id);
  if (!top.length) return [];

  const rows = await db.query<Omit<RetrievedChunk, "similarity">>(
    `SELECT c.id, c.document_id AS "documentId", d.title AS "documentTitle", v.version,
            c.page, c.content
       FROM chunks c
       JOIN documents d ON d.id = c.document_id
       JOIN document_versions v ON v.id = c.version_id AND v.is_current
      WHERE c.user_id = $1 AND c.id = ANY($2::uuid[])`,
    [userId, top],
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  return top
    .map((id) => byId.get(id))
    .filter((r): r is Omit<RetrievedChunk, "similarity"> => !!r)
    .map((r) => ({ ...r, similarity: sims.get(r.id) ?? null }));
}
