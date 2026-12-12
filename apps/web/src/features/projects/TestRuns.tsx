import { Chip } from '../../components/ui/chip';
import { useNames } from '../../lib/queries';
import { useTestRuns } from './useProjects';

/** Recorded test runs, newest first, with the output in a terminal-style block. */
export function TestRuns({ projectId }: { projectId: string }) {
  const name = useNames();
  const runs = useTestRuns(projectId, true);
  const list = runs.data ?? [];
  if (!list.length) return <p className="text-small text-muted">No test runs yet. Employees run the project's test command with run_tests.</p>;
  return (
    <ul aria-label="Test runs" className="flex flex-col gap-3">
      {list.slice(0, 10).map((r) => (
        <li key={r.id} className="flex flex-col gap-2">
          <div className="flex items-center gap-3 text-small">
            <Chip tone={r.exitCode === 0 ? 'good' : 'bad'}>{r.exitCode === 0 ? 'Passed' : `Failed (exit ${r.exitCode ?? 'none'})`}</Chip>
            <code className="font-mono text-label text-ink-2">{r.command}</code>
            <span className="text-label text-muted">{name(r.employeeId)} · {new Date(r.startedAt).toLocaleString()}</span>
          </div>
          <pre className="max-h-56 overflow-auto rounded-md border border-line bg-bg-sunken p-3 font-mono text-label leading-relaxed text-ink-2">{r.output}</pre>
        </li>
      ))}
    </ul>
  );
}
