import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import type { Db } from "../db/index.js";
import {
  HttpError,
  createUser,
  currentUser,
  endSession,
  requireAuth,
  startSession,
  verifyLogin,
} from "../auth.js";

const credentials = z.object({
  email: z.string().trim().email("Enter a valid email address.").max(254),
  password: z
    .string()
    .min(8, "Password must be at least 8 characters.")
    .max(200, "Password is too long."),
});

function parseCredentials(body: unknown) {
  const parsed = credentials.safeParse(body);
  if (!parsed.success) throw new HttpError(400, parsed.error.issues[0].message);
  return parsed.data;
}

export function authRouter(db: Db, opts: { rateLimit?: boolean } = {}) {
  const router = Router();

  // Slow down password guessing. Disabled in tests.
  const limiter =
    opts.rateLimit === false
      ? (_req: unknown, _res: unknown, next: () => void) => next()
      : rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: "draft-7", legacyHeaders: false });

  router.post("/signup", limiter, async (req, res) => {
    const { email, password } = parseCredentials(req.body);
    const user = await createUser(db, email, password);
    await startSession(db, res, user.id);
    res.status(201).json({ user });
  });

  router.post("/login", limiter, async (req, res) => {
    const { email, password } = parseCredentials(req.body);
    const user = await verifyLogin(db, email, password);
    if (!user) throw new HttpError(401, "Email or password is incorrect.");
    await startSession(db, res, user.id);
    res.json({ user });
  });

  router.post("/logout", async (req, res) => {
    await endSession(db, req, res);
    res.json({ ok: true });
  });

  router.get("/me", requireAuth(db), (req, res) => {
    res.json({ user: currentUser(req) });
  });

  // Delete the account and, through ON DELETE CASCADE, everything it owns.
  router.delete("/account", requireAuth(db), async (req, res) => {
    const user = currentUser(req);
    await db.query("DELETE FROM users WHERE id = $1", [user.id]);
    await endSession(db, req, res);
    res.json({ ok: true });
  });

  return router;
}
