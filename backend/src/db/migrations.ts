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
];
