/**
 * Schema migrations, applied in order. Never edit a migration that has shipped;
 * add a new one instead.
 */
export interface Migration {
  id: string;
  statements: string[];
}

export const migrations: Migration[] = [
  {
    id: "001_extensions",
    statements: ["CREATE EXTENSION IF NOT EXISTS vector"],
  },
  {
    id: "002_users_sessions",
    statements: [
      `CREATE TABLE users (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        email text NOT NULL,
        password_hash text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      )`,
      "CREATE UNIQUE INDEX users_email_lower_idx ON users (lower(email))",
      // Only a SHA-256 hash of the session token is stored, so a database leak
      // doesn't hand out working sessions.
      `CREATE TABLE sessions (
        token_hash text PRIMARY KEY,
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expires_at timestamptz NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      )`,
      "CREATE INDEX sessions_user_idx ON sessions (user_id)",
    ],
  },
];
