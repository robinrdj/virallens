import fs from "node:fs";
import pg from "pg";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { config } from "../config.js";
import { migrations } from "./migrations.js";

/**
 * Minimal database interface used by the whole app.
 * Two implementations: a real Postgres pool (Neon in production) and
 * embedded PGlite (local dev and tests). Both run the same SQL.
 */
export interface Queryable {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
}

export interface Db extends Queryable {
  /** Run fn inside a transaction; rolls back if it throws. */
  transaction<R>(fn: (tx: Queryable) => Promise<R>): Promise<R>;
  close(): Promise<void>;
  readonly kind: "postgres" | "pglite";
}

function fromPool(pool: pg.Pool): Db {
  return {
    kind: "postgres",
    async query(sql, params) {
      const res = await pool.query(sql, params as unknown[]);
      return res.rows;
    },
    async transaction(fn) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const tx: Queryable = {
          async query(sql, params) {
            const res = await client.query(sql, params as unknown[]);
            return res.rows;
          },
        };
        const out = await fn(tx);
        await client.query("COMMIT");
        return out;
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    },
    async close() {
      await pool.end();
    },
  };
}

function fromPglite(lite: PGlite): Db {
  return {
    kind: "pglite",
    async query(sql, params) {
      const res = await lite.query(sql, params as unknown[]);
      return res.rows as never;
    },
    async transaction(fn) {
      return lite.transaction(async (t) =>
        fn({
          async query(sql, params) {
            const res = await t.query(sql, params as unknown[]);
            return res.rows as never;
          },
        }),
      );
    },
    async close() {
      await lite.close();
    },
  };
}

/** Open a database connection and bring the schema up to date. */
export async function openDb(opts: { url?: string; pgliteDir?: string } = {}): Promise<Db> {
  // An explicitly requested PGlite directory (tests use "memory") always wins.
  const url = opts.pgliteDir ? undefined : (opts.url ?? config.databaseUrl);
  let db: Db;
  if (url) {
    db = fromPool(new pg.Pool({ connectionString: url, max: 5 }));
  } else {
    const dir = opts.pgliteDir ?? config.pgliteDir;
    if (dir !== "memory") fs.mkdirSync(dir, { recursive: true });
    // Always pass ONE options object. new PGlite(undefined, opts) silently drops opts,
    // which leaves pgvector unloaded (caught by the health test; see AI_USAGE_LOG.md).
    const lite = new PGlite({
      ...(dir === "memory" ? {} : { dataDir: dir }),
      extensions: { vector },
    });
    db = fromPglite(lite);
  }
  await migrate(db);
  return db;
}

/** Apply any migrations that haven't run yet, in order, each in its own transaction. */
export async function migrate(db: Db): Promise<void> {
  await db.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    id text PRIMARY KEY,
    applied_at timestamptz NOT NULL DEFAULT now()
  )`);
  const done = new Set(
    (await db.query<{ id: string }>("SELECT id FROM schema_migrations")).map((r) => r.id),
  );
  for (const m of migrations) {
    if (done.has(m.id)) continue;
    await db.transaction(async (tx) => {
      for (const stmt of m.statements) await tx.query(stmt);
      await tx.query("INSERT INTO schema_migrations (id) VALUES ($1)", [m.id]);
    });
  }
}
