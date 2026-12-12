import { cn } from '../../lib/cn';
import type { DiffView } from './useProjects';

function tone(line: string): string {
  if (line.startsWith('# ')) return 'text-ink font-medium';
  if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff --git') || line.startsWith('index ')) return 'text-muted';
  if (line.startsWith('@@')) return 'text-[var(--act-researching)]';
  if (line.startsWith('+')) return 'text-[var(--act-completed)] bg-[rgb(155_231_161/0.06)]';
  if (line.startsWith('-')) return 'text-danger bg-danger-soft';
  if (line.startsWith('new file:')) return 'text-[var(--act-completed)]';
  return 'text-ink-2';
}

/** A unified diff as plain text lines with colour by kind. React escapes the text, so nothing in a diff is markup. */
export function DiffViewer({ diff }: { diff: DiffView }) {
  if (diff.tooLarge) {
    return (
      <div role="status" className="flex flex-col gap-2 rounded-md border border-line bg-bg-sunken p-4 text-small text-ink-2">
        <p>The diff is too large to show here. Open the worktree in your editor to read it.</p>
        {diff.stat ? <pre className="overflow-x-auto font-mono text-label text-muted">{diff.stat}</pre> : null}
      </div>
    );
  }
  if (!diff.diff.trim()) return <p className="text-small text-muted">No changes on {diff.branch} yet.</p>;
  return (
    <pre aria-label={`Diff of ${diff.branch} against ${diff.base}`} className="max-h-[520px] overflow-auto rounded-md border border-line bg-bg-sunken py-3 font-mono text-label leading-relaxed">
      {diff.diff.split('\n').map((line, i) => (
        <div key={i} className={cn('whitespace-pre px-4', tone(line))}>{line || ' '}</div>
      ))}
    </pre>
  );
}
