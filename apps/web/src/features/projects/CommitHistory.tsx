import { useHistory } from './useProjects';

/** The last 50 commits of one branch. */
export function CommitHistory({ projectId, branch }: { projectId: string; branch: string }) {
  const h = useHistory(projectId, branch, true);
  if (h.isLoading) return <p className="text-small text-muted">Loading…</p>;
  if (h.isError) return <p role="alert" className="text-small text-danger">Could not read the history: {String((h.error as Error).message)}</p>;
  return (
    <ol aria-label={`Commits on ${branch}`} className="flex flex-col">
      {(h.data ?? []).map((c) => (
        <li key={c.sha} className="grid grid-cols-[80px_minmax(0,1fr)_140px] gap-3 border-b border-line py-2 text-small last:border-b-0">
          <code className="font-mono text-label text-muted">{c.sha.slice(0, 8)}</code>
          <span className="truncate text-ink">{c.subject}</span>
          <span className="truncate text-right text-label text-muted">{c.author}</span>
        </li>
      ))}
    </ol>
  );
}
