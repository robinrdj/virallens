import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import type { NextFunction, Request, Response } from "express";
import type { Db } from "./db/index.js";
import { config } from "./config.js";

export const SESSION_COOKIE = "vl_session";
const SESSION_DAYS = 7;
const BCRYPT_ROUNDS = 12;

// Used to keep login timing the same whether or not the email exists.
const DUMMY_HASH = bcrypt.hashSync("not-a-real-password", BCRYPT_ROUNDS);

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface User {
  id: string;
  email: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** Set by requireAuth. The ONLY trusted source of the caller's identity. */
      user?: User;
    }
  }
}

function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_ROUNDS);
}

export async function createUser(db: Db, email: string, password: string): Promise<User> {
  const passwordHash = await hashPassword(password);
  try {
    const rows = await db.query<User>(
      "INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id, email",
      [email.trim(), passwordHash],
    );
    return rows[0];
  } catch (err: unknown) {
    if ((err as { code?: string }).code === "23505") {
      throw new HttpError(409, "An account with this email already exists.");
    }
    throw err;
  }
}

export async function verifyLogin(db: Db, email: string, password: string): Promise<User | null> {
  const rows = await db.query<User & { password_hash: string }>(
    "SELECT id, email, password_hash FROM users WHERE lower(email) = lower($1)",
    [email.trim()],
  );
  const row = rows[0];
  const ok = await bcrypt.compare(password, row?.password_hash ?? DUMMY_HASH);
  return row && ok ? { id: row.id, email: row.email } : null;
}

export async function startSession(db: Db, res: Response, userId: string): Promise<void> {
  const token = crypto.randomBytes(32).toString("base64url");
  const expires = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000);
  // Housekeeping: drop this user's expired sessions.
  await db.query("DELETE FROM sessions WHERE user_id = $1 AND expires_at <= now()", [userId]);
  await db.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)", [
    hashToken(token),
    userId,
    expires,
  ]);
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: config.isProd,
    expires,
    path: "/",
  });
}

export async function endSession(db: Db, req: Request, res: Response): Promise<void> {
  const token = req.cookies?.[SESSION_COOKIE];
  if (typeof token === "string") {
    await db.query("DELETE FROM sessions WHERE token_hash = $1", [hashToken(token)]);
  }
  res.clearCookie(SESSION_COOKIE, { path: "/" });
}

/** Look up the session cookie; attach req.user or reject with 401. */
export function requireAuth(db: Db) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const token = req.cookies?.[SESSION_COOKIE];
      if (typeof token !== "string" || !token) throw new HttpError(401, "Please log in.");
      const rows = await db.query<User>(
        `SELECT u.id, u.email FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = $1 AND s.expires_at > now()`,
        [hashToken(token)],
      );
      if (!rows[0]) throw new HttpError(401, "Your session has expired. Please log in again.");
      req.user = rows[0];
      next();
    } catch (err) {
      next(err);
    }
  };
}

/** Helper for route handlers: the authenticated user, or throw. */
export function currentUser(req: Request): User {
  if (!req.user) throw new HttpError(401, "Please log in.");
  return req.user;
}
