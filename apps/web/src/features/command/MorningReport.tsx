import { useQuery } from '@tanstack/react-query';
import { api, ApiError } from '../../lib/api';
import type { TaskDetailView, TaskView } from '../../lib/types';
import { Link } from 'react-router';
import { useNames, usePendingApprovals, useTasks } from '../../lib/queries';
import { useMode } from '../demo/mode';
import { STATUS_LABEL } from '../projects/useProjects';
import { useStats } from './useStats';

type Props = { close: () => void; decisions: () => void };
type ReportTask = Pick<TaskView, 'id' | 'title' | 'status' | 'updatedAt'> & { employeeName: string | null; verification?: TaskDetailView['verification'] };
interface Report {
  window: { since: string; until: string };
  approvals: { id: string }[];
  tasks: { completed: ReportTask[]; failed: ReportTask[]; awaitingApproval: ReportTask[]; blocked: ReportTask[] };
  limits: { seq: number; employeeName: string | null; reason: string | null; limit: string; taskId: string | null }[];
  escalations: { messageId: string; body: string }[];
  uncertain: { opId: string; employeeName: string; tool: string; args: unknown }[];
  stopped: { employeeName: string }[];
  spend: { costUsd: number; turns: number };
}

export function MorningReport({ close, decisions }: Props) {
  const demo = useMode(s => s.mode === 'demo');
  const report = useQuery({ queryKey: ['morning', demo], queryFn: () => api<Report>('GET', '/api/reports/morning'),
    retry: false, staleTime: 0, refetchInterval: 60000 });
  if (report.error instanceof ApiError && report.error.status === 404) return <ActivitySummary close={close} decisions={decisions} />;
  if (report.isError) return <p role="alert">Morning report unavailable. <button className="underline" onClick={() => void report.refetch()}>Retry</button></p>;
  const r = report.data;
  if (!r) return <p role="status">Loading report…</p>;
  const pending = r.approvals.length + r.tasks.awaitingApproval.length;
  const group = (label: string, rows: ReportTask[]) => <section aria-label={label}>
    <h3 className="mb-2 font-medium">{label} · {rows.length}</h3>
    {rows.map(t => <Link key={t.id} className="block break-words border-t border-line py-3 hover:text-action" to={'/deliverables?task=' + t.id} onClick={close}>
      <strong>{t.title}</strong>
      <p className="text-label text-ink-2">{STATUS_LABEL[t.status]} · {t.employeeName ?? 'Unassigned'} · {new Date(t.updatedAt).toLocaleString()}</p>
      <p className="text-label">{t.verification?.status === 'verified' ? 'Verified' : t.verification?.status === 'failed' ? 'Verification failed' : 'Unverified'} · <span className="text-action">Review evidence →</span></p>
      {t.verification?.reasons?.map((reason,i) => <p key={i} className="text-label text-muted">{reason}</p>)}
    </Link>)}
  </section>;
  return <div className="space-y-5 break-words text-small">
    <header>
      <p className="text-label text-action">{demo ? 'Demo company · ' : ''}{new Date(r.window.since).toLocaleString()} – {new Date(r.window.until).toLocaleString()}</p>
      <h2 className="text-h2">Morning report</h2>
      <p className="text-muted">Recorded activity · Supervised mode</p>
      <button className="text-label underline" disabled={report.isFetching} onClick={() => void report.refetch()}>Refresh report</button>
    </header>
    <div className="grid grid-cols-2 gap-2">
      {[['Completed', r.tasks.completed.length], ['Failed tasks', r.tasks.failed.length], ['Decisions now', pending],
        ['Recorded cost', '$' + r.spend.costUsd.toFixed(4)]].map(([label,value]) =>
        <div key={label} className="rounded-md border border-line bg-bg-sunken p-3"><p className="text-label text-muted">{label}</p><strong className="text-h3">{value}</strong></div>)}
    </div>
    <p className="text-label text-muted">{r.spend.turns} turns recorded. Missing costs are excluded. Decisions, blockers and stopped staff are current.</p>
    {!!pending && <button onClick={decisions} className="text-action underline">Open pending decisions</button>}
    {r.uncertain.map(call => <article key={call.opId} className="rounded-md border border-danger p-3">
      <strong>{call.employeeName} · {call.tool}</strong>
      <p>This may already have run before the restart. Check the result before repeating it.</p>
      <details><summary className="cursor-pointer">Review arguments</summary>
        <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all text-label">{JSON.stringify(call.args,null,2)}</pre></details>
    </article>)}
    {!!r.stopped.length && <p>Stopped · {r.stopped.map(e => e.employeeName).join(', ')}</p>}
    {group('Awaiting approval', r.tasks.awaitingApproval)}
    {group('Blocked or waiting', r.tasks.blocked)}
    {group('Failed in this period', r.tasks.failed)}
    {group('Completed in this period', r.tasks.completed)}
    {r.limits.map(l => <p key={l.seq} className="border-t border-line pt-2">{l.employeeName} · {l.reason || l.limit}
      {l.taskId && <Link className="ml-2 underline" to={'/deliverables?task=' + l.taskId} onClick={close}>Open task</Link>}</p>)}
    {!!r.escalations.length && <details><summary className="cursor-pointer">Escalations · {r.escalations.length}</summary>
      {r.escalations.map(m => <p key={m.messageId} className="whitespace-pre-wrap py-2">{m.body}</p>)}</details>}
  </div>;
}

function ActivitySummary({ close, decisions }: Props) {
  const tasks = useTasks();
  const approvals = usePendingApprovals();
  const stats = useStats('24h');
  const name = useNames();
  const demo = useMode(s => s.mode === 'demo');
  if (tasks.isError || approvals.isError || stats.isError) return <p role="alert">Report unavailable. <button className="underline"
    onClick={() => { void tasks.refetch(); void approvals.refetch(); void stats.refetch(); }}>Retry</button></p>;
  if (!tasks.data || !approvals.data || !stats.data) return <p role="status">Loading report…</p>;
  const since = stats.dataUpdatedAt - 86_400_000;
  const rows = [...tasks.data].sort((a,b) => b.updatedAt.localeCompare(a.updatedAt));
  const waiting = rows.filter(t => t.status === 'awaiting_approval');
  const blocked = rows.filter(t => t.status === 'blocked' || t.status === 'failed');
  const changes = rows.filter(t => Date.parse(t.updatedAt) >= since && !waiting.includes(t) && !blocked.includes(t));
  const s = stats.data;
  const cost = s.usage.measured.costUsd;
  const group = (label: string, items: typeof rows) => <section aria-label={label}>
    <h3 className="mb-2 font-medium">{label} · {items.length}</h3>
    {items.map(t => <Link key={t.id} className="block break-words border-t border-line py-3 hover:text-action" to={'/deliverables?task=' + t.id} onClick={close}>
      <span className="block font-medium">{t.title}</span>
      <span className="text-label text-ink-2">{STATUS_LABEL[t.status]} · {t.assigneeId ? name(t.assigneeId) : 'Unassigned'} · {new Date(t.updatedAt).toLocaleString()}</span>
      <span className="block text-label text-action">Review history and evidence →</span>
    </Link>)}
  </section>;
  return <div className="space-y-5 text-small">
    <header>
      <p className="text-label text-action">{demo ? 'Demo company · ' : ''}Last 24 hours · {new Date(stats.dataUpdatedAt).toLocaleString()}</p>
      <h2 className="text-h2">Morning report</h2>
      <p className="text-muted">On-demand summary of recorded work. Overnight automation is off.</p>
    </header>
    <div className="grid grid-cols-2 gap-2">
      {[['Completed tasks', s.tasks.completed], ['Failed turns', s.failures24h], ['Decisions now', waiting.length + approvals.data.length],
        ['Reported cost', cost === null ? 'Unknown' : '$' + cost.toFixed(4)]].map(([label,value]) =>
        <div key={label} className="rounded-md border border-line bg-bg-sunken p-3"><p className="text-label text-muted">{label}</p><strong className="text-h3">{value}</strong></div>)}
    </div>
    <p className="text-label text-muted">Completed tasks may be unverified. Cost excludes estimates and unavailable usage.</p>
    {!!(approvals.data.length + waiting.length) && <button onClick={decisions} className="text-action underline">Open pending decisions</button>}
    {group('Awaiting your approval', waiting)}
    {group('Blocked or failed now', blocked)}
    {group('Other tasks updated in 24 hours', changes)}
    {!!s.recentFailures.length && <section><h3 className="font-medium">Recent failed turns</h3>
      {s.recentFailures.filter(f => Date.parse(f.endedAt) >= since).map(f => <p key={f.activationId} className="break-words py-1">{f.employeeName ?? name(f.employeeId)} · {f.error || 'No reason recorded'}</p>)}
    </section>}
  </div>;
}
