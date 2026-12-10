import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import type { Db } from "../db/index.js";
import type { Embedder } from "../ai/embeddings.js";
import { ProviderBusyError, type Answerer } from "../ai/answerer.js";
import { HttpError, currentUser, requireAuth } from "../auth.js";
import { answerQuestion } from "../qa.js";

const body = z.object({
  question: z.string().trim().min(1, "Type a question.").max(2000, "Question is too long (2,000 characters max)."),
  // Recent turns, kept by the browser only. Nothing is stored on the server.
  history: z
    .array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(8000) }))
    .max(12)
    .default([]),
});

export function chatRouter(db: Db, embedder: Embedder, answerer: Answerer, opts: { rateLimit?: boolean } = {}) {
  const router = Router();
  router.use(requireAuth(db));

  const limiter =
    opts.rateLimit === false
      ? (_req: unknown, _res: unknown, next: () => void) => next()
      : rateLimit({
          windowMs: 60 * 1000,
          limit: 20,
          keyGenerator: (req) => currentUser(req).id,
          message: { error: "Too many questions in a minute. Please wait a moment." },
          standardHeaders: "draft-7",
          legacyHeaders: false,
        });

  router.post("/", limiter, async (req, res) => {
    const parsed = body.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, parsed.error.issues[0].message);
    const { question, history } = parsed.data;
    try {
      res.json(await answerQuestion(db, embedder, answerer, currentUser(req).id, question, history));
    } catch (err) {
      if (err instanceof ProviderBusyError) {
        console.warn("[chat] AI provider busy after retries");
        throw new HttpError(503, "The AI service is busy right now (common on the free tier). Please try again in a minute.");
      }
      console.error(err);
      throw new HttpError(502, "Couldn't get an answer right now. Please try again.");
    }
  });

  return router;
}
