import { feedRow } from '../activity/ActivityFeed';
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { USAGE_KINDS, type SimployeesEvent, type UsageKind } from '@simployees/shared';
import { api } from '../../lib/api';
import { useEmployeeEvents } from '../../lib/queries';
import { useEvents } from '../../lib/store';
import type { EmployeeView, MetricsView, ProviderInfo, SessionView, UsageSum, UsageView } from '../../lib/types';
import { Chip } from '../../components/ui/chip';
import { keys } from '../../lib/queries';
import { Empty, KIND_HELP, KIND_LABEL, KindChip, Stat, time } from './ui';

const n = (v: number | null) => (v === null ? 'none reported' : v.toLocaleString());
const usd = (v: number | null) => (v === null ? 'none reported' : `$${v.toFixed(4)}`);
const empty = (r: { isLoading: boolean; isError: boolean }, what: string) =>
  r.isLoading ? <Empty>Loading…</Empty> : r.isError ? <p role="alert" className="text-small text-danger">Could not load {what}.</p> : null;

function Totals({ kind, sum }: { kind: UsageKind; sum: UsageSum }) {
  return (
    <section aria-label={`${KIND_LABEL[kind]} usage`} className="flex flex-col gap-3 rounded-md border border-line p-4">
      <div className="flex items-center justify-between gap-3">
        <KindChip kind={kind} /><span className="text-label text-muted">{sum.turns} {sum.turns === 1 ? 'turn' : 'turns'}</span>
      </div>
      <p className="text-label text-muted">{KIND_HELP[kind]}</p>
      {kind === 'unavailable' ? null : (
        <dl className="grid grid-cols-3 gap-3">
          <Stat label="Input tokens" value={n(sum.inputTokens)} />
          <Stat label="Output tokens" value={n(sum.outputTokens)} />
          <Stat label="Cost" value={usd(sum.costUsd)} />
        </dl>
      )}
    </section>
  );
}

/** Each kind has its own block; measured, estimated and unavailable are never added together. */
export function UsageTab({ employee, provider }: { employee: EmployeeView; provider: ProviderInfo | undefined }) {
  const q = useQuery({ queryKey: ['usage', employee.id], queryFn: () => api<UsageView>('GET', `/api/employees/${employee.id}/usage`) });
  const e = empty(q, 'usage'); if (e) return e;
  const { totals, sessions } = q.data!;
  const any = USAGE_KINDS.some((k) => totals[k].turns > 0);
  return (
    <div className="flex flex-col gap-4">
      <p className="text-small text-ink-2">
        {provider ? `${provider.label} reports usage as ${provider.capabilities.usage}.` : 'This runtime\'s usage reporting is not known right now.'} Figures of different kinds are shown apart and never added together.
      </p>
      {any ? USAGE_KINDS.filter((k) => totals[k].turns > 0).map((k) => <Totals key={k} kind={k} sum={totals[k]} />) : <Empty>No turns have run yet, so there is no usage to show.</Empty>}
      {sessions.length ? (
        <section aria-label="Usage by session" className="flex flex-col">
          <h3 className="mb-2 text-label font-medium text-muted">By session</h3>
          <ul className="flex flex-col">
            {sessions.map((s) => (
              <li key={`${s.sessionId}-${s.kind}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line py-2.5 text-small last:border-b-0">
                <span className="font-mono text-label text-muted">{s.sessionId.slice(4, 12)}</span>
                <KindChip kind={s.kind} />
                <span className="text-ink-2">{s.turns} {s.turns === 1 ? 'turn' : 'turns'}</span>
                {s.kind === 'unavailable' ? null : <span className="ml-auto font-mono text-label text-ink-2">in {n(s.inputTokens)} · out {n(s.outputTokens)} · {usd(s.costUsd)}</span>}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

export function MetricsTab({ employee }: { employee: EmployeeView }) {
  const m = useQuery({ queryKey: ['metrics', employee.id], queryFn: () => api<MetricsView>('GET', `/api/employees/${employee.id}/metrics`) });
  const u = useQuery({ queryKey: ['usage', employee.id], queryFn: () => api<UsageView>('GET', `/api/employees/${employee.id}/usage`) });
  const e = empty(m, 'metrics'); if (e) return e;
  const x = m.data!;
  const secs = (ms: number | null) => (ms === null ? 'no finished turns' : `${(ms / 1000).toFixed(1)} s`);
  const tokens = (u.data ? USAGE_KINDS.filter((k) => k !== 'unavailable' && u.data.totals[k].turns > 0) : []);
  return (
    <div className="flex flex-col gap-4">
      <dl className="grid grid-cols-2 gap-3">
        <Stat label="Tasks completed" value={x.tasksCompleted} note={x.tasksFailed ? `${x.tasksFailed} failed` : undefined} />
        <Stat label="Turn failure rate" value={x.failureRate === null ? 'none yet' : `${Math.round(x.failureRate * 100)}%`}
          note={`${x.activations.failed} failed of ${x.activations.done + x.activations.failed} finished`} />
        <Stat label="Average turn time" value={secs(x.avgTurnMs)} note="finished turns only" />
        <Stat label="Interrupted or cancelled" value={x.activations.interrupted + x.activations.cancelled} />
      </dl>
      <section aria-label="Tokens" className="flex flex-col gap-2">
        <h3 className="text-label font-medium text-muted">Tokens, by kind</h3>
        {tokens.length ? tokens.map((k) => (
          <p key={k} className="flex items-center gap-3 text-small text-ink-2">
            <KindChip kind={k} />in {n(u.data!.totals[k].inputTokens)} · out {n(u.data!.totals[k].outputTokens)}
          </p>
        )) : <Empty>No token counts reported.</Empty>}
      </section>
    </div>
  );
}

interface Problem { seq: number; ts: string; source: string; text: string }
const str = (v: unknown) => (typeof v === 'string' ? v : v === undefined || v === null ? '' : JSON.stringify(v));

/** Failures in the order they happened: tool errors, failed turns, failed sessions, notices. Text is as stored (already redacted). */
export function problemsFrom(events: SimployeesEvent[], employeeId: string): Problem[] {
  const out: Problem[] = [];
  for (const e of events) {
    if (e.employeeId !== employeeId) continue;
    const p = e.payload;
    const add = (source: string, text: string) => out.push({ seq: e.seq, ts: e.ts, source, text });
    if (e.type === 'turn.tool_result' && p.ok === false) add('Tool error', `${str(p.name)}: ${str(p.content)}`);
    else if (e.type === 'turn.ended' && p.status === 'error') add('Turn failed', str((p.error as { message?: string } | undefined)?.message) || 'No message was recorded.');
    else if (e.type === 'session.status' && p.status === 'failed') add('Session failed', str(p.message) || 'No message was recorded.');
    else if (e.type === 'limits.hit' || (e.type === 'system.notice' && p.opId)) {
      const row = feedRow(e, () => 'Employee');
      if (row) add(row.title, row.body ?? '');
    } else if (e.type === 'system.notice' && (p.level === 'error' || p.level === 'warn' || p.level === 'warning')) add('Notice', str(p.message));
  }
  return out.reverse();
}

export function ErrorsTab({ employee }: { employee: EmployeeView }) {
  const history = useEmployeeEvents(employee.id);
  const live = useEvents((s) => s.events);
  const sessions = useQuery({ queryKey: keys.sessions(employee.id), queryFn: () => api<SessionView[]>('GET', `/api/employees/${employee.id}/sessions`) });
  const problems = useMemo(() => {
    const bySeq = new Map<number, SimployeesEvent>();
    for (const e of [...(history.data?.events ?? []), ...live]) bySeq.set(e.seq, e);
    return problemsFrom([...bySeq.values()].sort((a, b) => a.seq - b.seq), employee.id);
  }, [history.data, live, employee.id]);
  const failedSessions = (sessions.data ?? []).filter((s) => s.lastError);
  if (!problems.length && !failedSessions.length) return <Empty>No errors recorded for this employee.</Empty>;
  return (
    <div className="flex flex-col gap-5">
      {failedSessions.length ? (
        <section aria-label="Session errors">
          <h3 className="mb-2 text-label font-medium text-muted">Last error per session</h3>
          <ul className="flex flex-col gap-2">
            {failedSessions.map((s) => (
              <li key={s.id} className="rounded-sm bg-danger-soft px-3 py-2.5 text-small text-danger">
                <span className="mr-2 text-label text-muted">{time(s.startedAt)}</span>{s.lastError}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {problems.length ? (
        <section aria-label="Errors">
          <h3 className="mb-2 text-label font-medium text-muted">Events</h3>
          <ul className="flex flex-col">
            {problems.map((p) => (
              <li key={p.seq} className="flex flex-col gap-1 border-b border-line py-3 first:pt-0 last:border-b-0">
                <span className="flex items-center gap-2"><Chip tone="bad">{p.source}</Chip><time dateTime={p.ts} className="ml-auto font-mono text-label text-muted">{time(p.ts)}</time></span>
                <p className="whitespace-pre-wrap break-words text-small text-ink-2">{p.text}</p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
