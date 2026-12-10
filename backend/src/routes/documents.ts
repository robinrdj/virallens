import { Router, type NextFunction, type Request, type Response } from "express";
import multer from "multer";
import { z } from "zod";
import type { Db } from "../db/index.js";
import type { Embedder } from "../ai/embeddings.js";
import { HttpError, currentUser, requireAuth } from "../auth.js";
import {
  addVersion,
  createDocument,
  deleteDocument,
  listDocuments,
  listVersions,
  type UploadedFile,
} from "../documents.js";

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

// Files are held in memory only while they're processed. The original file is
// never written to disk or stored: only the extracted text chunks are kept.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
});

function singleFile(req: Request, res: Response, next: NextFunction) {
  upload.single("file")(req, res, (err: unknown) => {
    if (err instanceof multer.MulterError) {
      if (err.code === "LIMIT_FILE_SIZE") return next(new HttpError(413, "File is too large (25 MB max)."));
      return next(new HttpError(400, "Upload one file in the 'file' field."));
    }
    // Client disconnected or sent a broken multipart body: a client error, not a 500.
    if (err instanceof Error && /aborted|unexpected end/i.test(err.message)) {
      return next(new HttpError(400, "The upload didn't finish. Please try again."));
    }
    next(err);
  });
}

export function fileFromRequest(req: Request): UploadedFile {
  if (!req.file) throw new HttpError(400, "Choose a file to upload.");
  // Multer decodes filenames as latin1; browsers send UTF-8.
  const filename = Buffer.from(req.file.originalname, "latin1").toString("utf8").slice(0, 255);
  return { filename, bytes: req.file.buffer };
}

const idParam = z.string().uuid();
export function parseId(raw: unknown): string {
  const parsed = idParam.safeParse(raw);
  if (!parsed.success) throw new HttpError(404, "Document not found.");
  return parsed.data;
}

export function documentsRouter(db: Db, embedder: Embedder) {
  const router = Router();
  router.use(requireAuth(db));

  router.get("/", async (req, res) => {
    res.json({ documents: await listDocuments(db, currentUser(req).id) });
  });

  router.post("/", singleFile, async (req, res) => {
    const doc = await createDocument(db, embedder, currentUser(req).id, fileFromRequest(req));
    res.status(201).json({ document: doc });
  });

  router.get("/:id/versions", async (req, res) => {
    res.json({ versions: await listVersions(db, currentUser(req).id, parseId(req.params.id)) });
  });

  router.post("/:id/versions", singleFile, async (req, res) => {
    const doc = await addVersion(db, embedder, currentUser(req).id, parseId(req.params.id), fileFromRequest(req));
    res.status(201).json({ document: doc });
  });

  router.delete("/:id", async (req, res) => {
    await deleteDocument(db, currentUser(req).id, parseId(req.params.id));
    res.json({ ok: true });
  });

  return router;
}
