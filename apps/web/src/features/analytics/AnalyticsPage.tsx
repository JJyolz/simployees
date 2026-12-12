import { useState } from 'react';
import { BarChart3 } from 'lucide-react';
import { PageHeader } from '../../components/PageHeader';
import { EmptyState } from '../../components/ui/empty-state';
import { Select } from '../../components/ui/field';
import { Panel } from '../../components/ui/panel';
import { SINCE_LABELS, useAnalytics, type Analytics, type Since, type UsageRow } from '../command/useStats';
import { ColumnChart, HATCH, Swatch } from './charts';

const nf = new Intl.NumberFormat('en-US');

function TasksOverTime({ a }: { a: Analytics }) {
  const hourly = a.bucket === 'hour';
  const total = a.tasksOverTime.reduce((n, b) => n + b.completed, 0);
  if (!total) return <p className="text-small text-muted">No task was completed in this window.</p>;
  const bars = a.tasksOverTime.map((b) => {
    const d = new Date(b.start);
    const label = hourly ? `${String(d.getUTCHours()).padStart(2, '0')}h` : `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
    return { label, value: b.completed, tip: `${hourly ? `${b.start.slice(0, 13).replace('T', ' ')}:00` : b.start.slice(0, 10)} UTC: ${b.completed} completed` };
  });
  return (
    <>
      <ColumnChart bars={bars} label="Tasks completed over time" color="var(--act-completed)" labelEvery={Math.ceil(bars.length / 8)} />
      <p className="mt-2 text-label text-muted">{total} completed in total. Times are UTC, one bar per {hourly ? 'hour' : 'day'}.</p>
    </>
  );
}

function UsageByEmployee({ rows }: { rows: UsageRow[] }) {
  if (!rows.length) return <p className="text-small text-muted">No usage was recorded in this window.</p>;
  const max = Math.max(1, ...rows.map((r) => r.measured.tokens + r.estimated.tokens));
  return (
    <div className="flex flex-col gap-4">
      <ul aria-label="Legend" className="flex flex-wrap gap-x-5 gap-y-1 text-small text-ink-2">
        <li className="flex items-center gap-2"><Swatch kind="measured" />Measured tokens (reported by the provider)</li>
        <li className="flex items-center gap-2"><Swatch kind="estimated" />Estimated tokens (approximate)</li>
        <li className="text-muted">Unavailable turns have no token count and are listed as counts.</li>
      </ul>
      <ul aria-label="Tokens by employee" className="flex flex-col gap-2">
        {rows.map((r) => (
          <li key={r.employeeId} className="grid grid-cols-[160px_1fr] items-center gap-3">
            <span className="truncate text-small text-ink">{r.name}</span>
            <span className="flex h-4 gap-[2px]" role="img" aria-label={`${r.name}: ${nf.format(r.measured.tokens)} measured tokens, ${nf.format(r.estimated.tokens)} estimated tokens`}>
              {r.measured.tokens ? <span className="rounded-[3px]" style={{ width: `${(r.measured.tokens / max) * 100}%`, background: 'var(--viz-measured)' }} /> : null}
              {r.estimated.tokens ? <span className="rounded-[3px]" style={{ width: `${(r.estimated.tokens / max) * 100}%`, background: HATCH }} /> : null}
            </span>
          </li>
        ))}
      </ul>
      <table className="w-full text-left text-small">
        <caption className="sr-only">Usage by employee, one column per kind</caption>
        <thead className="text-label text-muted">
          <tr><th scope="col" className="py-2 font-normal">Employee</th><th scope="col" className="py-2 text-right font-normal">Measured tokens</th>
            <th scope="col" className="py-2 text-right font-normal">Estimated tokens</th><th scope="col" className="py-2 text-right font-normal">Unavailable turns</th></tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.employeeId} className="border-t border-line">
              <th scope="row" className="py-2 font-normal text-ink">{r.name}</th>
              <td className="py-2 text-right font-mono text-ink">{nf.format(r.measured.tokens)}</td>
              <td className="py-2 text-right font-mono text-ink">{nf.format(r.estimated.tokens)}</td>
              <td className="py-2 text-right font-mono text-ink">{nf.format(r.unavailableTurns)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Counts({ title, items }: { title: string; items: [string, number][] }) {
  return (
    <Panel title={title}>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-2">
        {items.map(([k, v]) => (
          <div key={k} className="flex items-baseline justify-between border-b border-line pb-2">
            <dt className="text-small text-ink-2">{k}</dt>
            <dd className="font-mono text-body text-ink">{v}</dd>
          </div>
        ))}
      </dl>
    </Panel>
  );
}

export function AnalyticsPage() {
  const [since, setSince] = useState<Since>('7d');
  const q = useAnalytics(since);
  const a = q.data;
  return (
    <div className="mx-auto max-w-[1200px] px-4 py-6 min-[900px]:px-8 min-[900px]:py-10">
      <PageHeader title="Analytics" lead="Usage and cost, each figure marked measured, estimated or unavailable. The three kinds are never added together."
        actions={(
          <div className="w-48">
            <label htmlFor="an-since" className="sr-only">Time window</label>
            <Select id="an-since" value={since} onChange={(e) => setSince(e.target.value as Since)}>
              {(Object.keys(SINCE_LABELS) as Since[]).map((k) => <option key={k} value={k}>{SINCE_LABELS[k]}</option>)}
            </Select>
          </div>
        )} />
      {q.isError ? <p role="alert" className="text-small text-danger">Could not load analytics. Is the server running?</p> : null}
      {!a ? (q.isError ? null : <p className="text-small text-muted">Loading…</p>) : (
        <div className="flex flex-col gap-6">
          <Panel title="Tasks completed over time"><TasksOverTime a={a} /></Panel>
          <Panel title="Usage by employee"><UsageByEmployee rows={a.usageByEmployee} /></Panel>
          <Panel title="Turn duration">
            {a.turnDurations.n ? (
              <>
                <ColumnChart label="Turn duration distribution" color="var(--act-communicating)"
                  bars={a.turnDurations.buckets.map((b) => ({ label: b.label, value: b.count, tip: `${b.label}: ${b.count} ${b.count === 1 ? 'turn' : 'turns'}` }))} />
                <p className="mt-2 text-label text-muted">{a.turnDurations.n} finished turns, from start to end of each activation.</p>
              </>
            ) : <p className="text-small text-muted">No turn finished in this window.</p>}
          </Panel>
          <div className="grid grid-cols-2 gap-6">
            <Counts title="Meetings" items={[['Created', a.meetings.total], ['Ended', a.meetings.ended], ['Failed', a.meetings.failed], ['Active now', a.meetings.active]]} />
            <Counts title="Workflow runs" items={[['Started', a.workflows.total], ['Completed', a.workflows.completed], ['Failed', a.workflows.failed], ['Running now', a.workflows.running]]} />
          </div>
          {!a.usageByEmployee.length && !a.meetings.total && !a.workflows.total && !a.turnDurations.n ? (
            <EmptyState icon={BarChart3} title="Nothing to chart yet">Once employees take turns, hold meetings or finish tasks, the charts above fill in. Nothing here is simulated.</EmptyState>
          ) : null}
        </div>
      )}
    </div>
  );
}
