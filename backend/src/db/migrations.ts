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
  {
    id: "003_documents",
    statements: [
      // A document is the thing the user names and manages. Each upload of it
      // is a version. Only one version per document is current.
      `CREATE TABLE documents (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )`,
      "CREATE INDEX documents_user_idx ON documents (user_id)",
      `CREATE TABLE document_versions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        version int NOT NULL,
        filename text NOT NULL,
        kind text NOT NULL,
        size_bytes int NOT NULL,
        sha256 text NOT NULL,
        page_count int NOT NULL DEFAULT 0,
        is_current boolean NOT NULL DEFAULT false,
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (document_id, version)
      )`,
      "CREATE INDEX document_versions_user_idx ON document_versions (user_id)",
      // At most one current version per document, enforced by the database.
      "CREATE UNIQUE INDEX document_versions_one_current ON document_versions (document_id) WHERE is_current",
    ],
  },
];
