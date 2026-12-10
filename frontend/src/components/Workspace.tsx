"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { api, ApiError } from "@/lib/api";
import { DocumentsPanel, type DocumentSummary } from "./DocumentsPanel";
import { ChatPanel } from "./ChatPanel";

interface User {
  id: string;
  email: string;
}

export function Workspace() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [documents, setDocuments] = useState<DocumentSummary[]>([]);
  const [chatKey, setChatKey] = useState(0);
  const [confirmDelete, setConfirmDelete] = useState(false);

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

  async function deleteAccount() {
    await api("/auth/account", { method: "DELETE" }).catch(() => {});
    router.replace("/");
  }

  async function logout() {
    await api("/auth/logout", { method: "POST" }).catch(() => {});
    router.replace("/login");
  }

  if (!user) {
    return <div className="flex flex-1 items-center justify-center text-sm text-muted">Loading…</div>;
  }

  return (
    // On desktop the workspace is exactly one screen tall and the panels scroll inside it.
    // flex-none stops flex-1 from letting the content stretch it past the screen.
    <div className="flex flex-1 flex-col md:h-dvh md:flex-none md:overflow-hidden">
      <header className="flex items-center justify-between border-b border-border bg-surface px-4 py-3">
        <span className="font-semibold">ViralLens Docs</span>
        <div className="flex items-center gap-3 text-sm">
          <span className="hidden text-muted sm:inline">{user.email}</span>
          {confirmDelete ? (
            <>
              <span className="text-xs text-danger">Delete your account and every document?</span>
              <button
                onClick={deleteAccount}
                className="rounded-md px-2 py-1 text-xs font-medium text-danger hover:bg-background"
              >
                Delete for good
              </button>
              <button onClick={() => setConfirmDelete(false)} className="rounded-md px-2 py-1 text-xs text-muted">
                Cancel
              </button>
            </>
          ) : (
            <button onClick={() => setConfirmDelete(true)} className="text-xs text-muted hover:text-danger">
              Delete account
            </button>
          )}
          <button onClick={logout} className="rounded-md border border-border px-3 py-1 hover:bg-background">
            Log out
          </button>
        </div>
      </header>
      <div className="flex flex-1 flex-col md:min-h-0 md:flex-row">
        <aside className="w-full border-b border-border bg-surface p-4 md:w-80 md:shrink-0 md:overflow-y-auto md:border-b-0 md:border-r">
          <DocumentsPanel
            documents={documents}
            onChange={loadDocuments}
            onRemoved={() => setChatKey((k) => k + 1)}
          />
        </aside>
        <main className="flex min-h-[70dvh] flex-1 flex-col p-4 md:min-h-0">
          {/* Remounting on delete clears answers that may quote the deleted document. */}
          <ChatPanel key={chatKey} hasDocuments={documents.length > 0} />
        </main>
      </div>
    </div>
  );
}
