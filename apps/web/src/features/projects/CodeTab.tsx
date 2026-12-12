import { RestoreWorktree } from './RestoreWorktree';
import { useId, useState, type FormEvent } from 'react';
import { GitBranch, GitMerge } from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import { useNames, usePendingApprovals } from '../../lib/queries';
import { Button } from '../../components/ui/button';
import { Chip } from '../../components/ui/chip';
import { EmptyState } from '../../components/ui/empty-state';
import { Field, Input, Select } from '../../components/ui/field';
import { Panel } from '../../components/ui/panel';
import { toast } from '../../components/ui/toast';
import { useApprovalDecision } from '../approvals/decide';
import { CommitHistory } from './CommitHistory';
import { DiffViewer } from './DiffViewer';
import { TestRuns } from './TestRuns';
import { useDiff, useProjectMutation, useWorktrees, type ProjectView, type WorktreeView } from './useProjects';

const errText = (e: unknown) => (e instanceof ApiError ? e.message : e instanceof Error ? e.message : String(e));
const Alert = ({ children }: { children: string }) =>
  <p role="alert" className="rounded-sm border border-[rgb(242_109_109/0.35)] bg-danger-soft px-3 py-2 text-small text-danger">{children}</p>;

function ConnectForm({ project }: { project: ProjectView }) {
  const id = useId();
  const [path, setPath] = useState('');
  const [error, setError] = useState<string | null>(null);
  const connect = useProjectMutation(() => api<ProjectView>('POST', `/api/projects/${project.id}/connect`, { path: path.trim() }), (p) => {
    setError(null);
    toast({ tone: 'ok', title: `Connected ${p.repoPath}`, detail: `Default branch ${p.defaultBranch}.` });
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (path.trim()) connect.mutate(undefined, { onError: (x) => setError(errText(x)) });
  };
  return (
    <EmptyState icon={GitBranch} title="Connect a local git repository">
      <p>Each member then works in their own git worktree on their own branch. Nothing is merged, pushed or deployed without you.</p>
      <form onSubmit={submit} className="mt-4 flex flex-col gap-3" noValidate>
        <Field id={`${id}-path`} label="Repository folder" hint="The full path of a folder in the repository, like C:\code\my-app.">
          <Input id={`${id}-path`} value={path} onChange={(e) => setPath(e.target.value)} maxLength={500} autoComplete="off" aria-describedby={`${id}-path-hint`} />
        </Field>
        {error ? <Alert>{error}</Alert> : null}
        <div><Button type="submit" variant="primary" disabled={!path.trim() || connect.isPending}>{connect.isPending ? 'Connecting…' : 'Connect repository'}</Button></div>
      </form>
    </EmptyState>
  );
}

function TestCommand({ project }: { project: ProjectView }) {
  const id = useId();
  const [value, setValue] = useState(project.testCommand ?? '');
  const save = useProjectMutation(() => api('PATCH', `/api/projects/${project.id}`, { testCommand: value.trim() || null }),
    () => toast({ tone: 'ok', title: 'Test command saved' }));
  return (
    <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); save.mutate(undefined, { onError: (x) => toast({ tone: 'error', title: 'Not saved', detail: errText(x) }) }); }}>
      <div className="w-72"><Field id={`${id}-tc`} label="Test command"><Input id={`${id}-tc`} value={value} onChange={(e) => setValue(e.target.value)} maxLength={500} placeholder="npm test" /></Field></div>
      <Button type="submit" size="sm" disabled={save.isPending || value.trim() === (project.testCommand ?? '')}>Save</Button>
    </form>
  );
}

function MergeRequests({ project }: { project: ProjectView }) {
  const name = useNames();
  const pending = (usePendingApprovals().data ?? []).filter((a) => a.kind === 'merge' && (a.detail as { projectId?: string }).projectId === project.id);
  const { decide, isPending } = useApprovalDecision();
  if (!pending.length) return null;
  return (
    <Panel title="Merge requests waiting for you">
      <ul aria-label="Merge requests" className="flex flex-col gap-3">
        {pending.map((a) => (
          <li key={a.id} className="flex items-start gap-3">
            <GitMerge aria-hidden className="mt-0.5 size-4 shrink-0 text-[var(--act-awaiting-approval)]" />
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <p className="text-small text-ink"><span className="font-medium">{name(a.employeeId)}</span>: {a.summary}</p>
              <div className="flex gap-2">
                <Button size="sm" variant="secondary" disabled={isPending} onClick={() => decide({ id: a.id, decision: 'approve' })}>Approve merge</Button>
                <Button size="sm" variant="danger" disabled={isPending} onClick={() => decide({ id: a.id, decision: 'deny' })}>Deny</Button>
              </div>
            </div>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

function WorktreeRow({ project, ws, selected, onSelect, onPr }: {
  project: ProjectView; ws: WorktreeView; selected: boolean; onSelect: () => void; onPr: (r: { path: string; command: string }) => void;
}) {
  const name = useNames();
  const who = name(ws.employeeId);
  const merge = useProjectMutation(() => api('POST', `/api/projects/${project.id}/worktrees/${ws.employeeId}/merge-request`, {}),
    () => toast({ tone: 'ok', title: `Merge request for ${who}`, detail: 'Approve or deny it below. Nothing is merged before you decide.' }));
  const pr = useProjectMutation(() => api<{ path: string; command: string }>('POST', `/api/projects/${project.id}/worktrees/${ws.employeeId}/prepare-pr`, {}), onPr);
  const fail = (title: string) => ({ onError: (e: unknown) => toast({ tone: 'error', title, detail: errText(e) }) });
  return (
    <li className="grid grid-cols-3 min-[1250px]:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_auto] items-center gap-x-4 gap-y-1 border-b border-line py-3 last:border-b-0">
      <span className="text-small font-medium text-ink">{who}</span>
      <span className="flex min-w-0 items-center gap-2 max-[1249px]:col-span-2">
        <code className="truncate font-mono text-label text-ink-2">{ws.branch}</code>
        {ws.ahead !== null ? <Chip>{ws.ahead} ahead</Chip> : null}
        {ws.dirty ? <Chip tone="waiting">uncommitted</Chip> : null}
      </span>
      <span className="flex flex-wrap gap-2 max-[1249px]:col-span-3">
        <Button size="sm" variant="secondary" className={selected ? 'bg-surface-2' : undefined} onClick={onSelect} aria-pressed={selected}>View diff</Button>
        <Button size="sm" disabled={merge.isPending || !ws.ahead} onClick={() => merge.mutate(undefined, fail('No merge request'))}>Request merge</Button>
        <Button size="sm" variant="quiet" disabled={pr.isPending || !ws.ahead} onClick={() => pr.mutate(undefined, fail('Could not prepare the PR'))}>Prepare PR</Button>
      </span>
      <RestoreWorktree project={project} ws={ws} who={who} />
      {ws.lastMerge ? (
        <p className="col-span-3 flex flex-wrap items-center gap-2 text-label text-ink-2" aria-label={`Last merge of ${who}'s branch`}>
          <Chip tone={ws.lastMerge.status === 'merged' ? 'good' : 'bad'}>{ws.lastMerge.status === 'merged' ? 'Merged' : ws.lastMerge.status === 'conflicts' ? 'Conflicts' : 'Refused'}</Chip>
          <span className="min-w-0 break-words">{ws.lastMerge.note}</span>
          <span className="shrink-0 text-muted">{new Date(ws.lastMerge.at).toLocaleString()}</span>
        </p>
      ) : null}
    </li>
  );
}

/** The Code tab: connect a repo, one worktree per member, diffs, merge requests, PR text, history and test runs. */
export function CodeTab({ project }: { project: ProjectView }) {
  const name = useNames();
  const connected = !!project.repoPath;
  const worktrees = useWorktrees(project.id, connected);
  const [selected, setSelected] = useState<string | null>(null);
  const [branch, setBranch] = useState(project.defaultBranch);
  const [pr, setPr] = useState<{ path: string; command: string } | null>(null);
  const diff = useDiff(project.id, selected);
  const create = useProjectMutation((employeeId: string) => api('POST', `/api/projects/${project.id}/worktrees`, { employeeId }));
  if (!connected) return project.status === 'active' ? <ConnectForm project={project} /> : <p className="text-small text-muted">This project is archived.</p>;

  const list = worktrees.data ?? [];
  const without = project.members.filter((m) => !list.some((w) => w.employeeId === m.employeeId));
  return (
    <div className="flex flex-col gap-6">
      <Panel>
        <div className="flex flex-wrap items-end justify-between gap-6">
          <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 break-all text-small">
            <dt className="text-muted">Repository</dt><dd className="font-mono text-label text-ink">{project.repoPath}</dd>
            <dt className="text-muted">Base branch</dt><dd className="text-ink">{project.defaultBranch} {project.protectedBranches.includes(project.defaultBranch) ? <Chip>protected</Chip> : null}</dd>
            {project.remoteUrl ? <><dt className="text-muted">Remote</dt><dd className="text-ink-2">{project.remoteUrl} <span className="text-muted">(Simployees never pushes)</span></dd></> : null}
          </dl>
          <TestCommand project={project} />
        </div>
      </Panel>

      <MergeRequests project={project} />

      <Panel title="Worktrees">
        {list.length ? (
          <ul aria-label="Worktrees">
            {list.map((ws) => <WorktreeRow key={ws.id} project={project} ws={ws} selected={selected === ws.employeeId} onPr={setPr}
              onSelect={() => setSelected((s) => (s === ws.employeeId ? null : ws.employeeId))} />)}
          </ul>
        ) : <p className="text-small text-muted">No worktrees yet. A member gets one when they start a task of this project.</p>}
        {without.length ? (
          <div className="mt-4 flex flex-wrap gap-2 border-t border-line pt-4">
            {without.map((m) => (
              <Button key={m.employeeId} size="sm" variant="quiet" disabled={create.isPending}
                onClick={() => create.mutate(m.employeeId, { onError: (e) => toast({ tone: 'error', title: 'No worktree', detail: errText(e) }) })}>
                Create worktree for {name(m.employeeId)}
              </Button>
            ))}
          </div>
        ) : null}
      </Panel>

      {pr ? (
        <Panel title="Pull request prepared">
          <p className="mb-2 text-small text-ink-2">The description is in <code className="font-mono">{pr.path}</code>. Simployees does not push or open pull requests. To open one yourself, push the branch and run:</p>
          <pre aria-label="gh command" className="overflow-x-auto rounded-md border border-line bg-bg-sunken p-3 font-mono text-label text-ink">{pr.command}</pre>
        </Panel>
      ) : null}

      {selected ? (
        <Panel title={`Diff: ${name(selected)}`}>
          {diff.isLoading ? <p className="text-small text-muted">Loading…</p> : diff.isError ? <Alert>{errText(diff.error)}</Alert> : diff.data ? <DiffViewer diff={diff.data} /> : null}
        </Panel>
      ) : null}

      <Panel title="Commit history" actions={(
        <div className="w-64">
          <Select aria-label="Branch" value={branch} onChange={(e) => setBranch(e.target.value)}>
            {[project.defaultBranch, ...list.map((w) => w.branch)].map((b) => <option key={b} value={b}>{b}</option>)}
          </Select>
        </div>
      )}>
        <CommitHistory projectId={project.id} branch={branch} />
      </Panel>

      <Panel title="Test runs"><TestRuns projectId={project.id} /></Panel>
    </div>
  );
}
