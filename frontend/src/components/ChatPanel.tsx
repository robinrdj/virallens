"use client";

import { Fragment, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { api } from "@/lib/api";

type Status = "answered" | "partial" | "not_found" | "unverified" | "passages" | "declined" | "no_documents";

interface Citation {
  id: string;
  documentId: string;
  documentTitle: string;
  version: number;
  page: number;
  quote: string;
  excerpt: string;
}

interface Answer {
  status: Status;
  answer: string;
  missing: string;
  citations: Citation[];
  mode: "model" | "stand-in";
}

type Message = { role: "user"; text: string } | { role: "assistant"; answer: Answer } | { role: "error"; text: string };

const STATUS_LABEL: Partial<Record<Status, { text: string; tone: string }>> = {
  partial: { text: "Partly answered", tone: "text-amber-700 dark:text-amber-400" },
  not_found: { text: "Not in your documents", tone: "text-muted" },
  unverified: { text: "No verified answer", tone: "text-danger" },
  passages: { text: "AI answers are off", tone: "text-muted" },
  declined: { text: "Couldn't answer", tone: "text-muted" },
};

/** Render answer text, turning [S1] markers into buttons that jump to the citation. */
function AnswerText({ text, onCite }: { text: string; onCite: (id: string) => void }) {
  const parts = text.split(/(\[S\d+\])/g);
  return (
    <p className="whitespace-pre-wrap leading-relaxed">
      {parts.map((p, i) => {
        const m = /^\[(S\d+)\]$/.exec(p);
        if (!m) return <Fragment key={i}>{p}</Fragment>;
        return (
          <button
            key={i}
            onClick={() => onCite(m[1])}
            className="mx-0.5 rounded bg-accent/15 px-1 align-baseline text-xs font-semibold text-accent hover:bg-accent/25"
            aria-label={`Source ${m[1].slice(1)}`}
          >
            {m[1].slice(1)}
          </button>
        );
      })}
    </p>
  );
}

/** Table rows are stored as "| a | b |"; show them as "a · b" in quotes. */
function readable(text: string) {
  return text
    .split("\n")
    .map((l) => (l.trim().startsWith("|") ? l.replace(/^\s*\|\s*|\s*\|\s*$/g, "").replace(/\s*\|\s*/g, " · ") : l))
    .join("\n");
}

function CitationCard({ c, highlighted, kind }: { c: Citation; highlighted: boolean; kind: "quote" | "related" }) {
  const [open, setOpen] = useState(false);
  return (
    <li
      id={`cite-${c.id}`}
      className={`rounded-md border p-3 text-sm transition-colors ${
        highlighted ? "border-accent bg-accent/5" : "border-border bg-background"
      }`}
    >
      <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted">
        {kind === "quote" && <span className="rounded bg-accent/15 px-1 font-semibold text-accent">{c.id.slice(1)}</span>}
        <span className="font-medium text-foreground">{c.documentTitle}</span>
        <span>· page {c.page}</span>
        {c.version > 1 && <span>· version {c.version} (latest)</span>}
      </div>
      {kind === "quote" ? (
        <blockquote className="mt-2 border-l-2 border-accent pl-2 italic">&ldquo;{readable(c.quote)}&rdquo;</blockquote>
      ) : (
        <p className="mt-2 text-muted">{readable(c.quote)}</p>
      )}
      <button onClick={() => setOpen((o) => !o)} className="mt-2 text-xs text-accent underline" aria-expanded={open}>
        {open ? `Hide the text from page ${c.page}` : `Show more from page ${c.page}`}
      </button>
      {open && (
        <div className="mt-2 rounded bg-surface p-2">
          <p className="mb-1 text-xs text-muted">
            Text around this {kind === "quote" ? "quote" : "part"} on page {c.page}, as read from your document:
          </p>
          <p className="max-h-64 overflow-auto whitespace-pre-wrap text-xs leading-relaxed">{readable(c.excerpt)}</p>
        </div>
      )}
    </li>
  );
}

function AssistantMessage({ answer }: { answer: Answer }) {
  const [highlight, setHighlight] = useState<string | null>(null);
  const label = STATUS_LABEL[answer.status];
  function cite(id: string) {
    setHighlight(id);
    document.getElementById(`cite-${id}`)?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
  return (
    <div className="rounded-lg border border-border bg-surface p-4">
      {label && <p className={`mb-2 text-xs font-semibold uppercase tracking-wide ${label.tone}`}>{label.text}</p>}
      <AnswerText text={answer.answer} onCite={cite} />
      {answer.missing && (
        <p className="mt-3 text-sm text-muted">
          <span className="font-medium">Not covered by your documents:</span> {answer.missing}
        </p>
      )}
      {answer.citations.length > 0 && (
        <div className="mt-4">
          {answer.status === "answered" || answer.status === "partial" ? (
            <>
              <p className="text-xs font-semibold text-muted">Where this answer comes from</p>
              <p className="mb-2 text-xs text-muted">
                Each quote below was found word for word in your document. The numbers in the answer point to them.
              </p>
            </>
          ) : (
            <p className="mb-2 text-xs font-semibold text-muted">Related parts of your documents</p>
          )}
          <ul className="flex flex-col gap-2">
            {answer.citations.map((c) => (
              <CitationCard
                key={c.id}
                c={c}
                highlighted={highlight === c.id}
                kind={answer.status === "answered" || answer.status === "partial" ? "quote" : "related"}
              />
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** Turns sent back as context for follow-up questions. */
function historyFrom(messages: Message[]) {
  const turns: { role: "user" | "assistant"; content: string }[] = [];
  for (const m of messages) {
    if (m.role === "user") turns.push({ role: "user", content: m.text });
    else if (m.role === "assistant" && (m.answer.status === "answered" || m.answer.status === "partial")) {
      turns.push({ role: "assistant", content: m.answer.answer });
    } else if (m.role === "assistant") {
      // Keep user/assistant alternation without passing on unverified text.
      turns.push({ role: "assistant", content: "(No answer from the documents.)" });
    }
  }
  return turns.slice(-6);
}

export function ChatPanel({ hasDocuments }: { hasDocuments: boolean }) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [standIn, setStandIn] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    api<{ answers: string }>("/status")
      .then((s) => setStandIn(s.answers === "stand-in"))
      .catch(() => {});
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, busy]);

  async function ask(e?: FormEvent) {
    e?.preventDefault();
    const q = question.trim();
    if (!q || busy) return;
    const history = historyFrom(messages);
    setMessages((m) => [...m, { role: "user", text: q }]);
    setQuestion("");
    setBusy(true);
    try {
      const answer = await api<Answer>("/chat", { method: "POST", body: JSON.stringify({ question: q, history }) });
      setMessages((m) => [...m, { role: "assistant", answer }]);
    } catch (err) {
      setMessages((m) => [...m, { role: "error", text: err instanceof Error ? err.message : "Something went wrong." }]);
    } finally {
      setBusy(false);
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      ask();
    }
  }

  return (
    <section className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold">Ask your documents</h2>
        {messages.length > 0 && (
          <button onClick={() => setMessages([])} className="text-xs text-muted underline">
            Clear conversation
          </button>
        )}
      </div>
      {standIn && (
        <p className="mt-2 rounded-md border border-border bg-surface p-2 text-xs text-muted">
          AI answers are off on this server (no API key yet). You&apos;ll see the passages that best match your
          question instead.
        </p>
      )}

      <div className="mt-3 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pb-2">
        {messages.length === 0 && (
          <div className="rounded-md border border-dashed border-border p-6 text-sm text-muted">
            {hasDocuments ? (
              <>
                <p>Ask a question in plain language, for example &ldquo;What is the notice period?&rdquo;</p>
                <p className="mt-2">
                  Every answer cites the document and page it came from. If your documents don&apos;t say, you&apos;ll
                  be told instead of getting a guess. Conversations aren&apos;t saved.
                </p>
              </>
            ) : (
              <p>Upload a document to start asking questions.</p>
            )}
          </div>
        )}
        {messages.map((m, i) =>
          m.role === "user" ? (
            <div key={i} className="ml-auto max-w-[85%] rounded-lg bg-accent px-3 py-2 text-sm text-accent-foreground">
              {m.text}
            </div>
          ) : m.role === "assistant" ? (
            <AssistantMessage key={i} answer={m.answer} />
          ) : (
            <p key={i} role="alert" className="text-sm text-danger">
              {m.text}
            </p>
          ),
        )}
        {busy && (
          <p className="text-sm text-muted" aria-live="polite">
            Searching your documents…
          </p>
        )}
        <div ref={endRef} />
      </div>

      <form onSubmit={ask} className="mt-2 flex gap-2 border-t border-border pt-3">
        <label htmlFor="question" className="sr-only">
          Your question
        </label>
        <textarea
          id="question"
          rows={2}
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder={hasDocuments ? "Ask about your documents…" : "Upload a document first"}
          disabled={!hasDocuments}
          maxLength={2000}
          className="min-w-0 flex-1 resize-none rounded-md border border-border bg-surface px-3 py-2 text-sm outline-none focus:border-accent disabled:opacity-60"
        />
        <button
          type="submit"
          disabled={busy || !question.trim() || !hasDocuments}
          className="self-end rounded-md bg-accent px-4 py-2 text-sm font-medium text-accent-foreground hover:opacity-90 disabled:opacity-60"
        >
          Ask
        </button>
      </form>
    </section>
  );
}
