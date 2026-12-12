import { useContext, useState } from 'react';
import { ServerContracts } from '../../lib/contracts';
import { CircleAlert } from 'lucide-react';
import { PageHeader } from '../../components/PageHeader';
import { Panel } from '../../components/ui/panel';
import { Select } from '../../components/ui/field';
import { cn } from '../../lib/cn';
import { ActivityFeed } from '../activity/ActivityFeed';
import { ApprovalsPanel } from '../approvals/ApprovalsPanel';
import { useInspector } from '../inspector/InspectorProvider';
import { SINCE_LABELS, useStats, type Since, type Stats } from './useStats';
import { ObjectiveProposal } from './ObjectiveProposal';
import { OvernightPanel } from './OvernightPanel';
import { useMode } from '../demo/mode';

const nf = new Intl.NumberFormat('en-US');
const usd = (n: number) => `$${n.toFixed(n < 1 ? 4 : 2)}`;

function Tile({ label, value, hint, tone, wide }: { label: string; value: string; hint?: string; tone?: 'warn'; wide?: boolean }) {
  return (
    <li className={cn('flex flex-col gap-1 rounded-md border border-line bg-surface p-5', wide && 'col-span-2')}>
      <p className="text-label font-medium text-ink-2">{label}</p>
      <p className={cn('font-mono text-[28px] font-medium leading-tight tracking-[-0.02em]', tone === 'warn' ? 'text-danger' : 'text-ink')}>{value}</p>
      {hint ? <p className="text-label text-muted">{hint}</p> : null}
    </li>
  );
}

/** One tile per directive §18 figure. Usage keeps its three kinds on separate lines; they are never added up. */
function UsageTile({ usage, since }: { usage: Stats['usage']; since: Since }) {
  const rows: [string, string, string][] = [
    ['Measured', `${nf.format(usage.measured.tokens)} tokens`, usage.measured.costUsd === null ? 'cost n/a' : `${usd(usage.measured.costUsd)} reported`],
    ['Estimated', `${nf.format(usage.estimated.tokens)} tokens`, 'approximate, no cost'],
    ['Unavailable', `${nf.format(usage.unavailableCount)} ${usage.unavailableCount === 1 ? 'turn' : 'turns'}`, 'provider reported nothing'],
  ];
  return (
    <li className="col-span-2 flex flex-col gap-3 rounded-md border border-line bg-surface p-5 min-[900px]:col-span-3">
      <p className="text-label font-medium text-ink-2">Usage and cost · {SINCE_LABELS[since].toLowerCase()}</p>
      <dl className="grid grid-cols-[auto_1fr_auto] items-baseline gap-x-4 gap-y-1.5">
        {rows.map(([kind, amount, note]) => (
          <div key={kind} className="contents">
            <dt className="text-small font-medium text-ink-2">{kind}</dt>
            <dd className="font-mono text-body text-ink">{amount}</dd>
            <dd className="text-label text-muted">{note}</dd>
          </div>
        ))}
      </dl>
    </li>
  );
}

function Failures({ stats }: { stats: Stats }) {
  const inspector = useInspector();
  if (!stats.recentFailures.length) return <p className="text-small text-muted">No failed turns in this window.</p>;
  return (
    <ul aria-label="Recent failures" className="flex flex-col">
      {stats.recentFailures.map((f) => (
        <li key={f.activationId} className="flex gap-3 border-b border-line py-3 first:pt-0 last:border-b-0 last:pb-0">
          <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-danger" />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <div className="flex items-baseline gap-2">
              <button type="button" onClick={() => inspector.open(f.employeeId)} title="Open in the Agent Inspector"
                className="min-w-0 truncate rounded-sm text-left text-small font-medium text-ink underline-offset-4 hover:underline">{f.employeeName ?? 'View employee'}</button>
              <time dateTime={f.endedAt} className="ml-auto shrink-0 font-mono text-label text-muted">{new Date(f.endedAt).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}</time>
            </div>
            <p className="break-words text-small text-ink-2">{f.error || 'The turn failed without a message.'}</p>
          </div>
        </li>
      ))}
    </ul>
  );
}

export function CommandCenter() {
  const contracts = useContext(ServerContracts);
  const hasCorrectedStats = contracts.correctedStats;
  const demo = useMode((m) => m.mode === 'demo');
  const [since, setSince] = useState<Since>('24h');
  const q = useStats(since);
  const s = q.data;
  return (
    <div className="mx-auto max-w-[1200px] px-4 py-6 min-[900px]:px-8 min-[900px]:py-10">
      <PageHeader title="Command Center" lead="Who is working, what waits for you, and what went wrong, on one screen."
        actions={(
          <div className="w-48">
            <label htmlFor="cc-since" className="sr-only">Time window</label>
            <Select id="cc-since" value={since} onChange={(e) => setSince(e.target.value as Since)}>
              {(Object.keys(SINCE_LABELS) as Since[]).map((k) => <option key={k} value={k}>{SINCE_LABELS[k]}</option>)}
            </Select>
          </div>
        )} />
      {q.isError ? <p role="alert" className="mb-6 text-small text-danger">Could not load the figures. Is the server running?</p> : null}
      {!s ? <p className="text-small text-muted">Loading…</p> : (
        <>
          <ul aria-label="Key figures" className="grid grid-cols-2 gap-3 min-[900px]:grid-cols-4 min-[900px]:gap-4">
            <Tile label="Total employees" value={String(s.employees.total)} hint={`not archived · ${s.employees.offline} not started${hasCorrectedStats && s.employees.queued ? ` · ${s.employees.queued} queued` : ''}`} />
            <Tile label="Active employees" value={String(s.employees.active)} hint="running a turn" />
            <Tile label="Idle employees" value={String(s.employees.idle)} hint="session open, waiting" />
            <Tile label="Blocked employees" value={String(s.employees.blocked)} hint={s.employees.blocked ? 'waiting on something' : 'none blocked'} tone={s.employees.blocked ? 'warn' : undefined} />
            <Tile label="Running projects" value={String(s.projects.running)} hint="with work in flight" />
            <Tile label="Active meetings" value={String(s.meetings.active)} />
            <Tile label="Pending approvals" value={String(s.approvals.pending + s.approvals.tasksAwaiting)} hint={`${s.approvals.pending} tool, ${s.approvals.tasksAwaiting} task`} />
            <Tile label="Completed tasks" value={String(s.tasks.completed)} hint={SINCE_LABELS[since].toLowerCase()} />
            <Tile label="Execution failures" value={String(s.failures24h)} hint="last 24 hours" tone={s.failures24h ? 'warn' : undefined} />
            <UsageTile usage={s.usage} since={since} />
          </ul>
          <div className="mt-6 grid grid-cols-1 gap-6 min-[900px]:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
            <Panel title="Recent activity"><ActivityFeed label="Recent activity" limit={12} /></Panel>
            <div className="flex flex-col gap-6">
              <Panel title="Waiting for your decision"><ApprovalsPanel /></Panel>
              <Panel title="Failures"><Failures stats={s} /></Panel>
            </div>
          </div>
          {contracts.proposals || (contracts.overnight && !demo) ? (
            <div className="mt-6 grid grid-cols-1 gap-6 min-[900px]:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
              {contracts.proposals ? <Panel title="Company objective · Chief of Staff"><ObjectiveProposal /></Panel> : <div />}
              {contracts.overnight && !demo ? <Panel title="Overnight runs"><OvernightPanel /></Panel> : null}
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
