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
  chunkCount: number;
  emptyPages: number[];
  updatedAt: string;
}

const ACCEPT = ".pdf,.txt,.md,.markdown,.csv,application/pdf,text/plain,text/markdown,text/csv";

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function formatPages(pages: number[]) {
  if (pages.length <= 6) return pages.join(", ");
  return `${pages.slice(0, 5).join(", ")} and ${pages.length - 5} more`;
}

export function DocumentsPanel({
  documents,
  onChange,
  onRemoved,
}: {
  documents: DocumentSummary[];
  onChange: () => void;
  /** Called after a delete or a new version, when earlier answers may quote text that's gone. */
  onRemoved?: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  // Which document the next chosen file is a new version of (null = new document).
  const versionOf = useRef<DocumentSummary | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);

  function pickFile(target: DocumentSummary | null) {
    versionOf.current = target;
    inputRef.current?.click();
  }

  async function upload(file: File) {
    const target = versionOf.current;
    setError(null);
    setNotice(null);
    setBusy(target ? `Replacing ${target.title} with ${file.name}…` : `Reading and indexing ${file.name}…`);
    const form = new FormData();
    form.append("file", file);
    try {
      const { document } = await api<{ document: DocumentSummary }>(
        target ? `/documents/${target.id}/versions` : "/documents",
        { method: "POST", body: form },
      );
      if (target) {
        setNotice(`${document.title} is now version ${document.version}. Answers use only this version.`);
        onRemoved?.();
      }
      onChange();
    } catch (err) {
      setError(`${file.name}: ${err instanceof Error ? err.message : "Upload failed."}`);
    } finally {
      setBusy(null);
      versionOf.current = null;
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  async function remove(id: string) {
    setError(null);
    setNotice(null);
    setBusy("Deleting…");
    try {
      await api(`/documents/${id}`, { method: "DELETE" });
      onChange();
      onRemoved?.();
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
          onClick={() => pickFile(null)}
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
      <p className="text-xs text-muted">
        PDF, TXT, MD or CSV, up to 25 MB. Scanned pages can&apos;t be read yet. Have a newer copy of a document? Use
        &ldquo;New version&rdquo; so old answers stop.
      </p>

      {busy && (
        <p className="text-sm text-muted" aria-live="polite">
          {busy}
        </p>
      )}
      {notice && (
        <p className="text-sm text-accent" aria-live="polite">
          {notice}
        </p>
      )}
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
              <div className="min-w-0">
                <p className="truncate text-sm font-medium" title={d.filename}>
                  {d.title}
                </p>
                <p className="truncate text-xs text-muted" title={d.filename}>
                  v{d.version} · {d.pageCount} {d.pageCount === 1 ? "page" : "pages"} · {formatSize(d.sizeBytes)}
                  {d.version > 1 && ` · ${d.filename}`}
                </p>
                {d.emptyPages.length > 0 && (
                  <p className="mt-1 text-xs text-danger">
                    No readable text on {d.emptyPages.length === 1 ? "page" : "pages"} {formatPages(d.emptyPages)}{" "}
                    (probably scanned). Questions about {d.emptyPages.length === 1 ? "that page" : "those pages"}{" "}
                    can&apos;t be answered.
                  </p>
                )}
              </div>
              <div className="mt-2 flex flex-wrap gap-1">
                {confirmingId === d.id ? (
                  <>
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
                  </>
                ) : (
                  <>
                    <button
                      onClick={() => pickFile(d)}
                      disabled={!!busy}
                      className="rounded border border-border px-2 py-1 text-xs hover:bg-surface disabled:opacity-60"
                    >
                      New version
                    </button>
                    <button
                      onClick={() => setConfirmingId(d.id)}
                      disabled={!!busy}
                      className="rounded px-2 py-1 text-xs text-muted hover:bg-surface hover:text-danger disabled:opacity-60"
                    >
                      Delete
                    </button>
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
