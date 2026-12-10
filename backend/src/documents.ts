import crypto from "node:crypto";
import path from "node:path";
import type { Db } from "./db/index.js";
import { HttpError } from "./auth.js";
import { detectKind, extractPages, looksScanned, type Page } from "./ingest/extract.js";

export interface DocumentSummary {
  id: string;
  title: string;
  filename: string;
  version: number;
  pageCount: number;
  sizeBytes: number;
  updatedAt: string;
}

export interface UploadedFile {
  filename: string;
  bytes: Buffer;
}

/**
 * Every function here takes the user's ID and puts it in the WHERE clause.
 * That's what keeps one user's documents invisible to every other user.
 */
export async function listDocuments(db: Db, userId: string): Promise<DocumentSummary[]> {
  return db.query<DocumentSummary>(
    `SELECT d.id, d.title, v.filename, v.version, v.page_count AS "pageCount",
            v.size_bytes AS "sizeBytes", d.updated_at AS "updatedAt"
       FROM documents d
       JOIN document_versions v ON v.document_id = d.id AND v.is_current
      WHERE d.user_id = $1
      ORDER BY d.updated_at DESC`,
    [userId],
  );
}

/** Read and validate a file. Throws a user-facing error if it can't be used. */
export async function readFile(file: UploadedFile): Promise<{ kind: string; pages: Page[]; sha256: string }> {
  if (!file.bytes.length) throw new HttpError(400, "The file is empty.");
  const kind = detectKind(file.filename, file.bytes);
  const pages = await extractPages(kind, file.bytes);
  if (kind === "pdf" && looksScanned(pages)) {
    throw new HttpError(
      422,
      "This PDF has no readable text. It looks like a scan or image, and this version doesn't do OCR.",
    );
  }
  if (!pages.some((p) => p.text.trim())) throw new HttpError(422, "No text could be found in this file.");
  const sha256 = crypto.createHash("sha256").update(file.bytes).digest("hex");
  return { kind, pages, sha256 };
}

export function titleFromFilename(filename: string): string {
  const base = path.basename(filename, path.extname(filename)).trim();
  return (base || "Untitled").slice(0, 200);
}

export async function createDocument(db: Db, userId: string, file: UploadedFile): Promise<DocumentSummary> {
  const { kind, pages, sha256 } = await readFile(file);
  const id = await db.transaction(async (tx) => {
    const [doc] = await tx.query<{ id: string }>(
      "INSERT INTO documents (user_id, title) VALUES ($1, $2) RETURNING id",
      [userId, titleFromFilename(file.filename)],
    );
    await tx.query(
      `INSERT INTO document_versions
         (document_id, user_id, version, filename, kind, size_bytes, sha256, page_count, is_current)
       VALUES ($1, $2, 1, $3, $4, $5, $6, $7, true)`,
      [doc.id, userId, file.filename, kind, file.bytes.length, sha256, pages.length],
    );
    return doc.id;
  });
  return getDocument(db, userId, id);
}

export async function getDocument(db: Db, userId: string, documentId: string): Promise<DocumentSummary> {
  const rows = await db.query<DocumentSummary>(
    `SELECT d.id, d.title, v.filename, v.version, v.page_count AS "pageCount",
            v.size_bytes AS "sizeBytes", d.updated_at AS "updatedAt"
       FROM documents d
       JOIN document_versions v ON v.document_id = d.id AND v.is_current
      WHERE d.id = $1 AND d.user_id = $2`,
    [documentId, userId],
  );
  // Same 404 whether it doesn't exist or belongs to someone else.
  if (!rows[0]) throw new HttpError(404, "Document not found.");
  return rows[0];
}

/** Delete a document and, by cascade, every version and everything derived from it. */
export async function deleteDocument(db: Db, userId: string, documentId: string): Promise<void> {
  const rows = await db.query("DELETE FROM documents WHERE id = $1 AND user_id = $2 RETURNING id", [
    documentId,
    userId,
  ]);
  if (!rows.length) throw new HttpError(404, "Document not found.");
}
