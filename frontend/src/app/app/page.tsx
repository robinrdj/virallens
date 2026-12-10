export default function Workspace() {
  return (
    <div className="flex flex-1 flex-col md:flex-row">
      <aside className="w-full border-b border-border bg-surface p-4 md:w-80 md:border-b-0 md:border-r">
        <h2 className="text-sm font-semibold">Your documents</h2>
        <p className="mt-2 text-sm text-muted">Upload arrives in Stage 5.</p>
      </aside>
      <main className="flex flex-1 flex-col p-4">
        <h2 className="text-sm font-semibold">Ask a question</h2>
        <p className="mt-2 text-sm text-muted">Chat arrives in Stage 7.</p>
      </main>
    </div>
  );
}
