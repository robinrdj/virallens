"use client";

import { useRef, useState } from "react";
import { api } from "@/lib/api";

export interface DocumentSummary {
  id: string;
  title: string;
  filename: string;
  version: number;
  pageCount: number;
  sizeBytes: number;
  updatedAt: string;
}

const ACCEPT = ".pdf,.txt,.md,.markdown,.csv,application/pdf,text/plain,text/markdown,text/csv";

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function DocumentsPanel({
  documents,
  onChange,
}: {
  documents: DocumentSummary[];
  onChange: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);

  async function upload(file: File) {
    setError(null);
    setBusy(`Reading ${file.name}…`);
    const form = new FormData();
    form.append("file", file);
    try {
      await api("/documents", { method: "POST", body: form });
      onChange();
    } catch (err) {
      setError(`${file.name}: ${err instanceof Error ? err.message : "Upload failed."}`);
    } finally {
      setBusy(null);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  async function remove(id: string) {
    setError(null);
    setBusy("Deleting…");
    try {
      await api(`/documents/${id}`, { method: "DELETE" });
      onChange();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Delete failed.");
    } finally {
      setBusy(null);
      setConfirmingId(null);
    }
  }

  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold">Your documents</h2>
        <button
          onClick={() => inputRef.current?.click()}
          disabled={!!busy}
          className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-accent-foreground hover:opacity-90 disabled:opacity-60"
        >
          Upload
        </button>
        <input
          ref={inputRef}
          type="file"
          accept={ACCEPT}
          className="hidden"
          onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])}
        />
      </div>
      <p className="text-xs text-muted">PDF, TXT, MD or CSV, up to 25 MB. Scanned PDFs aren&apos;t supported yet.</p>

      {busy && <p className="text-sm text-muted">{busy}</p>}
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}

      {documents.length === 0 && !busy ? (
        <p className="rounded-md border border-dashed border-border p-4 text-sm text-muted">
          No documents yet. Upload one to start asking questions.
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {documents.map((d) => (
            <li key={d.id} className="rounded-md border border-border bg-background p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium" title={d.filename}>
                    {d.title}
                  </p>
                  <p className="text-xs text-muted">
                    v{d.version} · {d.pageCount} {d.pageCount === 1 ? "page" : "pages"} · {formatSize(d.sizeBytes)}
                  </p>
                </div>
                {confirmingId === d.id ? (
                  <div className="flex shrink-0 gap-1">
                    <button
                      onClick={() => remove(d.id)}
                      className="rounded px-2 py-1 text-xs font-medium text-danger hover:bg-surface"
                    >
                      Delete for good
                    </button>
                    <button
                      onClick={() => setConfirmingId(null)}
                      className="rounded px-2 py-1 text-xs text-muted hover:bg-surface"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    onClick={() => setConfirmingId(d.id)}
                    disabled={!!busy}
                    className="shrink-0 rounded px-2 py-1 text-xs text-muted hover:bg-surface hover:text-danger"
                  >
                    Delete
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
