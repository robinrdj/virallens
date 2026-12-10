"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { api, ApiError } from "@/lib/api";
import { DocumentsPanel, type DocumentSummary } from "./DocumentsPanel";

interface User {
  id: string;
  email: string;
}

export function Workspace() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [documents, setDocuments] = useState<DocumentSummary[]>([]);

  const onAuthError = useCallback(
    (err: unknown) => {
      if (err instanceof ApiError && err.status === 401) router.replace("/login");
    },
    [router],
  );

  const loadDocuments = useCallback(() => {
    api<{ documents: DocumentSummary[] }>("/documents")
      .then((r) => setDocuments(r.documents))
      .catch(onAuthError);
  }, [onAuthError]);

  useEffect(() => {
    api<{ user: User }>("/auth/me")
      .then((r) => {
        setUser(r.user);
        loadDocuments();
      })
      .catch(onAuthError);
  }, [loadDocuments, onAuthError]);

  async function logout() {
    await api("/auth/logout", { method: "POST" }).catch(() => {});
    router.replace("/login");
  }

  if (!user) {
    return <div className="flex flex-1 items-center justify-center text-sm text-muted">Loading…</div>;
  }

  return (
    <div className="flex flex-1 flex-col">
      <header className="flex items-center justify-between border-b border-border bg-surface px-4 py-3">
        <span className="font-semibold">ViralLens Docs</span>
        <div className="flex items-center gap-3 text-sm">
          <span className="hidden text-muted sm:inline">{user.email}</span>
          <button onClick={logout} className="rounded-md border border-border px-3 py-1 hover:bg-background">
            Log out
          </button>
        </div>
      </header>
      <div className="flex flex-1 flex-col md:flex-row">
        <aside className="w-full border-b border-border bg-surface p-4 md:w-80 md:border-b-0 md:border-r">
          <DocumentsPanel documents={documents} onChange={loadDocuments} />
        </aside>
        <main className="flex flex-1 flex-col p-4">
          <h2 className="text-sm font-semibold">Ask a question</h2>
          <p className="mt-2 text-sm text-muted">Chat arrives in Stage 7.</p>
        </main>
      </div>
    </div>
  );
}
