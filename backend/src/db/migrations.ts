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
  {
    id: "004_chunks",
    statements: [
      // Chunks exist only for the current version of a document: older versions'
      // chunks are deleted when a new version replaces them.
      `CREATE TABLE chunks (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        version_id uuid NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
        document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        chunk_index int NOT NULL,
        page int NOT NULL,
        content text NOT NULL,
        embedding vector(1024) NOT NULL,
        embedding_model text NOT NULL,
        tsv tsvector GENERATED ALWAYS AS (to_tsvector('english', content)) STORED
      )`,
      // Search is always "this user's chunks", so the user index is the main path.
      // No approximate (HNSW) index: with a per-user filter it can silently miss
      // results, and an exact scan over one user's chunks is fast at this scale.
      "CREATE INDEX chunks_user_idx ON chunks (user_id)",
      "CREATE INDEX chunks_version_idx ON chunks (version_id)",
      "CREATE INDEX chunks_tsv_idx ON chunks USING gin (tsv)",
      // Pages with no readable text, shown to the user as a warning.
      "ALTER TABLE document_versions ADD COLUMN empty_pages int[] NOT NULL DEFAULT '{}'",
    ],
  },
];
