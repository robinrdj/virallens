import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { openDb, type Db } from "../src/db/index.js";
import { createApp } from "../src/app.js";
import { localHashEmbedder } from "../src/ai/embeddings.js";

let db: Db;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  db = await openDb({ pgliteDir: "memory" });
  app = createApp({ db, embedder: localHashEmbedder(), rateLimit: false });
});
afterAll(async () => {
  await db.close();
});

const creds = { email: "alice@example.com", password: "correct horse" };

describe("accounts", () => {
  it("signs up, sets an httpOnly session cookie, and /me returns the user", async () => {
    const agent = request.agent(app);
    const res = await agent.post("/api/auth/signup").send(creds);
    expect(res.status).toBe(201);
    expect(res.body.user.email).toBe(creds.email);
    const cookie = String(res.headers["set-cookie"]);
    expect(cookie).toMatch(/vl_session=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);

    const me = await agent.get("/api/auth/me");
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe(creds.email);
  });

  it("rejects a duplicate email regardless of case", async () => {
    const res = await request(app)
      .post("/api/auth/signup")
      .send({ ...creds, email: "ALICE@example.com" });
    expect(res.status).toBe(409);
  });

  it("validates input", async () => {
    const res = await request(app).post("/api/auth/signup").send({ email: "nope", password: "x" });
    expect(res.status).toBe(400);
  });

  it("rejects a wrong password and an unknown email with the same message", async () => {
    const wrong = await request(app).post("/api/auth/login").send({ ...creds, password: "wrong pass" });
    const unknown = await request(app)
      .post("/api/auth/login")
      .send({ email: "nobody@example.com", password: "whatever1" });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.error).toBe(unknown.body.error);
  });

  it("requires a session for /me", async () => {
    expect((await request(app).get("/api/auth/me")).status).toBe(401);
    const forged = await request(app).get("/api/auth/me").set("Cookie", "vl_session=forged");
    expect(forged.status).toBe(401);
  });

  it("logout revokes the session on the server, not just the cookie", async () => {
    const agent = request.agent(app);
    const login = await agent.post("/api/auth/login").send(creds);
    expect(login.status).toBe(200);
    const token = /vl_session=([^;]+)/.exec(String(login.headers["set-cookie"]))![1];

    await agent.post("/api/auth/logout");
    // Replaying the old token must fail.
    const replay = await request(app).get("/api/auth/me").set("Cookie", `vl_session=${token}`);
    expect(replay.status).toBe(401);
  });

  it("stores only a hash of the session token", async () => {
    const agent = request.agent(app);
    const login = await agent.post("/api/auth/login").send(creds);
    const token = /vl_session=([^;]+)/.exec(String(login.headers["set-cookie"]))![1];
    const rows = await db.query("SELECT 1 FROM sessions WHERE token_hash = $1", [token]);
    expect(rows).toHaveLength(0);
  });

  it("deleting the account removes the user and all their sessions", async () => {
    const agent = request.agent(app);
    const signup = await agent
      .post("/api/auth/signup")
      .send({ email: "bob@example.com", password: "bob password" });
    const id = signup.body.user.id;
    expect((await agent.delete("/api/auth/account")).status).toBe(200);
    expect(await db.query("SELECT 1 FROM users WHERE id = $1", [id])).toHaveLength(0);
    expect(await db.query("SELECT 1 FROM sessions WHERE user_id = $1", [id])).toHaveLength(0);
  });
});
