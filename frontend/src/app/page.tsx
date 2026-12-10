import Link from "next/link";

export default function Home() {
  return (
    <main className="flex flex-1 items-center justify-center px-4 py-16">
      <div className="w-full max-w-xl">
        <h1 className="text-3xl font-semibold tracking-tight">Ask your documents.</h1>
        <p className="mt-3 text-muted leading-relaxed">
          Upload contracts, policies, manuals or reports, then ask questions in plain language. Every
          answer shows the document and page it came from. If your documents don&apos;t say, it tells
          you so instead of guessing.
        </p>
        <ul className="mt-6 space-y-2 text-sm text-muted">
          <li>Your documents are private to your account.</li>
          <li>Upload a new version and the old one stops being used.</li>
          <li>Delete a document and everything taken from it is deleted too.</li>
        </ul>
        <div className="mt-8 flex gap-3">
          <Link
            href="/signup"
            className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-accent-foreground hover:opacity-90"
          >
            Create account
          </Link>
          <Link
            href="/login"
            className="rounded-md border border-border bg-surface px-4 py-2 text-sm font-medium hover:bg-background"
          >
            Log in
          </Link>
        </div>
      </div>
    </main>
  );
}
