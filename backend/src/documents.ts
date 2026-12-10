import crypto from "node:crypto";
import path from "node:path";
import type { Db, Queryable } from "./db/index.js";
import { HttpError } from "./auth.js";
import { detectKind, emptyPageNumbers, extractPages, looksScanned, type Page } from "./ingest/extract.js";
import { chunkPages, type Chunk } from "./ingest/chunk.js";
import { toVectorLiteral, type Embedder } from "./ai/embeddings.js";

export interface DocumentSummary {
  id: string;
  title: string;
  filename: string;
  version: number;
  pageCount: number;
  sizeBytes: number;
  chunkCount: number;
  /** Page numbers with no readable text (likely scanned); they can't be searched. */
  emptyPages: number[];
  updatedAt: string;
}

export interface UploadedFile {
  filename: string;
  bytes: Buffer;
}

interface PreparedFile {
  kind: string;
  pages: Page[];
  chunks: Chunk[];
  vectors: number[][];
  sha256: string;
  emptyPages: number[];
}

const SUMMARY_SQL = `
  SELECT d.id, d.title, v.filename, v.version, v.page_count AS "pageCount",
         v.size_bytes AS "sizeBytes", v.empty_pages AS "emptyPages", d.updated_at AS "updatedAt",
         (SELECT count(*)::int FROM chunks c WHERE c.version_id = v.id) AS "chunkCount"
    FROM documents d
    JOIN document_versions v ON v.document_id = d.id AND v.is_current`;

/*
 * Every function here takes the user's ID and puts it in the WHERE clause.
 * That's what keeps one user's documents invisible to every other user.
 */

export async function listDocuments(db: Db, userId: string): Promise<DocumentSummary[]> {
  return db.query<DocumentSummary>(`${SUMMARY_SQL} WHERE d.user_id = $1 ORDER BY d.updated_at DESC`, [userId]);
}

export async function getDocument(db: Queryable, userId: string, documentId: string): Promise<DocumentSummary> {
  const rows = await db.query<DocumentSummary>(`${SUMMARY_SQL} WHERE d.id = $1 AND d.user_id = $2`, [
    documentId,
    userId,
  ]);
  // Same 404 whether it doesn't exist or belongs to someone else.
  if (!rows[0]) throw new HttpError(404, "Document not found.");
  return rows[0];
}

export function titleFromFilename(filename: string): string {
  const base = path.basename(filename, path.extname(filename)).trim();
  return (base || "Untitled").slice(0, 200);
}

/**
 * Read, validate, chunk and embed a file. All the slow and failure-prone work
 * happens here, BEFORE anything is written, so a failed upload leaves no trace.
 */
async function prepareFile(file: UploadedFile, title: string, embedder: Embedder): Promise<PreparedFile> {
  if (!file.bytes.length) throw new HttpError(400, "The file is empty.");
  const kind = detectKind(file.filename, file.bytes);
  const pages = await extractPages(kind, file.bytes);
  if (kind === "pdf" && looksScanned(pages)) {
    throw new HttpError(
      422,
      "This PDF has no readable text. It looks like a scan or image, and this version doesn't do OCR.",
    );
  }
  const chunks = chunkPages(pages);
  if (!chunks.length) throw new HttpError(422, "No text could be found in this file.");

  let vectors: number[][];
  try {
    // The title is prepended so each chunk carries a little document context.
    vectors = await embedder.embed(chunks.map((c) => embeddingText(title, c.content)), "document");
  } catch (err) {
    console.error(err);
    throw new HttpError(502, "The document couldn't be indexed right now. Please try again.");
  }
  const sha256 = crypto.createHash("sha256").update(file.bytes).digest("hex");
  return { kind, pages, chunks, vectors, sha256, emptyPages: kind === "pdf" ? emptyPageNumbers(pages) : [] };
}

export function embeddingText(title: string, content: string): string {
  return `Document: ${title}\n\n${content}`;
}

async function insertChunks(
  tx: Queryable,
  ids: { versionId: string; documentId: string; userId: string },
  prepared: PreparedFile,
  model: string,
) {
  const BATCH = 200;
  for (let start = 0; start < prepared.chunks.length; start += BATCH) {
    const slice = prepared.chunks.slice(start, start + BATCH);
    const params: unknown[] = [];
    const rows = slice.map((c, i) => {
      params.push(
        ids.versionId,
        ids.documentId,
        ids.userId,
        c.index,
        c.page,
        c.content,
        toVectorLiteral(prepared.vectors[start + i]),
        model,
      );
      const b = i * 8;
      return `($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}, $${b + 7}::vector, $${b + 8})`;
    });
    await tx.query(
      `INSERT INTO chunks (version_id, document_id, user_id, chunk_index, page, content, embedding, embedding_model)
       VALUES ${rows.join(", ")}`,
      params,
    );
  }
}

/** Upload a brand-new document (version 1). */
export async function createDocument(
  db: Db,
  embedder: Embedder,
  userId: string,
  file: UploadedFile,
): Promise<DocumentSummary> {
  const title = titleFromFilename(file.filename);

  // Guard against the most common way stale answers creep in: uploading a newer
  // copy as a second document instead of as a new version of the first one.
  const clash = await db.query<{ title: string; same_content: boolean }>(
    `SELECT d.title, false AS same_content FROM documents d
       JOIN document_versions v ON v.document_id = d.id AND v.is_current
      WHERE d.user_id = $1 AND lower(v.filename) = lower($2)
     UNION ALL
     SELECT d.title, true FROM documents d
       JOIN document_versions v ON v.document_id = d.id AND v.is_current
      WHERE d.user_id = $1 AND v.sha256 = $3
     LIMIT 1`,
    [userId, file.filename, crypto.createHash("sha256").update(file.bytes).digest("hex")],
  );
  if (clash[0]) {
    throw new HttpError(
      409,
      clash[0].same_content
        ? `You've already uploaded this exact file as "${clash[0].title}".`
        : `You already have a document named "${clash[0].title}". To replace it, use "New version" on that document.`,
    );
  }

  const prepared = await prepareFile(file, title, embedder);
  return db.transaction(async (tx) => {
    const [doc] = await tx.query<{ id: string }>(
      "INSERT INTO documents (user_id, title) VALUES ($1, $2) RETURNING id",
      [userId, title],
    );
    const [version] = await tx.query<{ id: string }>(
      `INSERT INTO document_versions
         (document_id, user_id, version, filename, kind, size_bytes, sha256, page_count, is_current, empty_pages)
       VALUES ($1, $2, 1, $3, $4, $5, $6, $7, true, $8) RETURNING id`,
      [
        doc.id,
        userId,
        file.filename,
        prepared.kind,
        file.bytes.length,
        prepared.sha256,
        prepared.pages.length,
        prepared.emptyPages,
      ],
    );
    await insertChunks(tx, { versionId: version.id, documentId: doc.id, userId }, prepared, embedder.model);
    return getDocument(tx, userId, doc.id);
  });
}

/**
 * Replace a document's content with a new version.
 * In one transaction: add the new version and its chunks, make it current, and
 * DELETE the previous versions' chunks. From the moment this commits, search
 * can only ever see the new version.
 */
export async function addVersion(
  db: Db,
  embedder: Embedder,
  userId: string,
  documentId: string,
  file: UploadedFile,
): Promise<DocumentSummary> {
  const current = await getDocument(db, userId, documentId);
  const prepared = await prepareFile(file, current.title, embedder);
  const [same] = await db.query(
    "SELECT 1 FROM document_versions WHERE document_id = $1 AND is_current AND sha256 = $2",
    [documentId, prepared.sha256],
  );
  if (same) throw new HttpError(409, "This file is identical to the current version.");

  return db.transaction(async (tx) => {
    // Lock the document row so two simultaneous uploads can't both become current.
    const locked = await tx.query("SELECT id FROM documents WHERE id = $1 AND user_id = $2 FOR UPDATE", [
      documentId,
      userId,
    ]);
    if (!locked.length) throw new HttpError(404, "Document not found.");
    const [{ next }] = await tx.query<{ next: number }>(
      "SELECT coalesce(max(version), 0) + 1 AS next FROM document_versions WHERE document_id = $1",
      [documentId],
    );
    await tx.query("UPDATE document_versions SET is_current = false WHERE document_id = $1 AND is_current", [
      documentId,
    ]);
    const [version] = await tx.query<{ id: string }>(
      `INSERT INTO document_versions
         (document_id, user_id, version, filename, kind, size_bytes, sha256, page_count, is_current, empty_pages)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, true, $9) RETURNING id`,
      [
        documentId,
        userId,
        next,
        file.filename,
        prepared.kind,
        file.bytes.length,
        prepared.sha256,
        prepared.pages.length,
        prepared.emptyPages,
      ],
    );
    await tx.query("DELETE FROM chunks WHERE document_id = $1 AND version_id <> $2", [documentId, version.id]);
    await insertChunks(tx, { versionId: version.id, documentId, userId }, prepared, embedder.model);
    await tx.query("UPDATE documents SET updated_at = now() WHERE id = $1", [documentId]);
    return getDocument(tx, userId, documentId);
  });
}

export interface VersionInfo {
  version: number;
  filename: string;
  sizeBytes: number;
  isCurrent: boolean;
  createdAt: string;
}

/** Version history. Old versions keep only this metadata; their text is gone. */
export async function listVersions(db: Db, userId: string, documentId: string): Promise<VersionInfo[]> {
  await getDocument(db, userId, documentId);
  return db.query<VersionInfo>(
    `SELECT version, filename, size_bytes AS "sizeBytes", is_current AS "isCurrent", created_at AS "createdAt"
       FROM document_versions WHERE document_id = $1 AND user_id = $2 ORDER BY version DESC`,
    [documentId, userId],
  );
}

/** Delete a document and, by cascade, every version and every chunk taken from it. */
export async function deleteDocument(db: Db, userId: string, documentId: string): Promise<void> {
  const rows = await db.query("DELETE FROM documents WHERE id = $1 AND user_id = $2 RETURNING id", [
    documentId,
    userId,
  ]);
  if (!rows.length) throw new HttpError(404, "Document not found.");
}

/**
 * Re-embed chunks made with a different embedding model (e.g. after switching
 * from the offline stand-in to a real API key). Chunk text is kept, so the
 * original file isn't needed. Vectors from different models are never mixed in
 * one search: retrieval filters on the current model.
 */
export async function reembedStaleChunks(db: Db, embedder: Embedder): Promise<number> {
  let total = 0;
  for (;;) {
    const rows = await db.query<{ id: string; content: string; title: string }>(
      `SELECT c.id, c.content, d.title FROM chunks c JOIN documents d ON d.id = c.document_id
        WHERE c.embedding_model <> $1 LIMIT 256`,
      [embedder.model],
    );
    if (!rows.length) return total;
    const vectors = await embedder.embed(rows.map((r) => embeddingText(r.title, r.content)), "document");
    for (let i = 0; i < rows.length; i++) {
      await db.query("UPDATE chunks SET embedding = $1::vector, embedding_model = $2 WHERE id = $3", [
        toVectorLiteral(vectors[i]),
        embedder.model,
        rows[i].id,
      ]);
    }
    total += rows.length;
  }
}
