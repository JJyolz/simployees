import { describe, readable } from './describe';
import { Link } from 'react-router';
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Bot, Info, UserRound, Wrench, type LucideIcon } from 'lucide-react';
import type { SimployeesEvent } from '@simployees/shared';
import { api } from '../../lib/api';
import { useBootstrap, useEmployees, useNames } from '../../lib/queries';
import { SIMULATED_PROVIDERS, SimulatedBadge } from '../../components/SimulatedBadge';
import { useEvents } from '../../lib/store';
import { useInspector } from '../inspector/InspectorProvider';

export type FeedKind = 'user' | 'agent' | 'tool' | 'system';
export interface FeedRow { kind: FeedKind; title: string; body?: string; simulated?: boolean }
type Names = (id: string | null | undefined) => string;

/** Icon, text label and colour token per kind; colour is never the only signal. */
export const KIND: Record<FeedKind, { label: string; icon: LucideIcon; color: string }> = {
  user: { label: 'CEO', icon: UserRound, color: 'var(--feed-user)' },
  agent: { label: 'Agent', icon: Bot, color: 'var(--feed-agent)' },
  tool: { label: 'Tool', icon: Wrench, color: 'var(--feed-tool)' },
  system: { label: 'System', icon: Info, color: 'var(--feed-system)' },
};
const HISTORY = 300;
const BODY_CHARS = 400;

const str = (v: unknown) => (typeof v === 'string' ? v : v === undefined || v === null ? '' : JSON.stringify(v));
const clip = (s: string, n = BODY_CHARS) => (s.length > n ? `${s.slice(0, n)}…` : s);
/** The text as a JSON object when the whole of it is one, else null. */
function asJsonObject(text: string): Record<string, unknown> | null {
  const t = text.trim();
  if (!t.startsWith('{') || !t.endsWith('}')) return null;
  try { const v: unknown = JSON.parse(t); return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null; } catch { return null; }
}
const status = (v: unknown) => str(v).replaceAll('_', ' ');

/** What one event means to the owner, or null for events that are only noise in a feed. */
export function feedRow(e: SimployeesEvent, name: Names): FeedRow | null {
  const p = e.payload;
  const who = name(e.employeeId);
  switch (e.type) {
    case 'message.created': {
      if (p.senderId === 'system' && p.type === 'approval_request') return null; // shown as approval.requested
      const kind: FeedKind = p.senderId === 'ceo' ? 'user' : p.senderId === 'system' ? 'system' : 'agent';
      return { kind, title: `${name(str(p.senderId))} → ${p.recipientId ? name(str(p.recipientId)) : 'channel'}`, body: describe(p.preview) };
    }
    case 'message.failed':
      return { kind: 'system', title: 'Message not delivered', body: str(p.reason) };
    case 'turn.text': {
      // structured output (the meeting chair's summary, a schema reply) arrives as JSON text: say what it is instead of dumping it
      const json = asJsonObject(str(p.text));
      if (json && typeof json.summary === 'string') return { kind: 'agent', title: `${who} wrote the meeting summary`, body: clip(json.summary) };
      if (json) return { kind: 'agent', title: who, body: `Structured reply (${Object.keys(json).slice(0, 6).join(', ')})` };
      return { kind: 'agent', title: who, body: clip(str(p.text)) };
    }
    case 'turn.tool_call':
      return { kind: 'tool', title: `${who} used ${str(p.name)}`, body: clip(describe(p.args), 200) };
    case 'turn.tool_result':
      return p.ok ? null : { kind: 'tool', title: `${str(p.name)} failed for ${who}`, body: clip(describe(p.content)) };
    case 'turn.ended': {
      const err = p.error as { message?: string } | undefined;
      return p.status === 'error' ? { kind: 'system', title: `${who}'s turn failed`, body: err?.message ?? '' } : null;
    }
    case 'approval.requested':
      return { kind: 'system', title: `${name(str(p.employeeId))} asks for your approval`, body: str(p.summary) };
    case 'approval.resolved':
      return p.status === 'expired'
        ? { kind: 'system', title: 'An approval request expired', body: str(p.note) }
        : { kind: 'user', title: `CEO ${str(p.status)} ${who}'s request`, body: str(p.note) };
    case 'task.created':
      return { kind: p.createdBy === 'ceo' ? 'user' : 'agent', title: `${name(str(p.createdBy))} created a task`, body: str(p.title) };
    case 'task.updated':
      return { kind: 'system', title: `Task "${str(p.title)}"`, body: p.from ? `${status(p.from)} → ${status(p.status)}` : status(p.status) };
    case 'session.status':
      if (p.status === 'stopped') return { kind: 'system', title: `${who} stopped` };
      if (p.status === 'failed') return { kind: 'system', title: `${who}'s session failed`, body: str(p.message) };
      return null;
    case 'limits.hit':
      if (p.limit === 'nudgesWithoutProgress') return { kind: 'system', title: who + ' · No progress after reminders', body: str(p.reason) };
      if (p.limit === 'repeatedFailedCalls') return { kind: 'system', title: who + ' · Turn stopped after repeated errors',
        body: 'Review the failed tool call before restarting. ' + str(p.reason) };
      if (p.limit === 'budget') return { kind: 'system', title: who + ' · Paid turn refused',
        body: `Check the ${str(p.scope)} budget before retrying. ${str(p.reason)}` };
      if (p.limit === 'taskHandoffs') return { kind: 'system', title: who + ' · Handoff limit reached',
        body: `The CEO must choose the next owner. ${str(p.reason)}` };
      return { kind: 'system', title: 'A limit was reached', body: `${str(p.limit)} (${str(p.value)})` };
    case 'meeting.started':
      return { kind: 'system', title: 'Meeting started', body: str(p.title) };
    case 'meeting.turn':
      return { kind: 'agent', title: name(str(p.speakerId)) + ' spoke in a meeting', body: clip(describe(p.preview)) };
    case 'system.notice':
      if (p.opId) return { kind: 'system', title: who + ' · Tool result unknown',
        body: 'Check for changes before retrying. The tool may have run before the restart. ' + str(p.message) };
      return { kind: 'system', title: 'Notice', body: str(p.message) };
    case 'employee.created':
      return { kind: 'system', title: `${str(p.name)} was hired` };
    default:
      return null;
  }
}

const involves = (e: SimployeesEvent, id: string) =>
  e.employeeId === id || [e.payload.senderId, e.payload.recipientId, e.payload.employeeId, e.payload.assigneeId].includes(id);

/** Who did it: the sender of a message, else the employee the event belongs to. */
const actor = (e: SimployeesEvent) => (e.type === 'message.created' ? String(e.payload.senderId ?? '') : e.employeeId ?? '');

const time = (ts: string) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** Recent history (REST) plus live events (socket), newest first. `employeeId` narrows it to one employee. */
export function ActivityFeed({ employeeId, label = 'Live activity', limit = 80, onInspect }: { onInspect?: () => void; employeeId?: string; label?: string; limit?: number }) {
  const name = useNames();
  const seq = useBootstrap().data?.seq;
  const history = useQuery({
    queryKey: ['events', 'history'],
    enabled: seq !== undefined,
    staleTime: Infinity,
    queryFn: () => api<{ events: SimployeesEvent[] }>('GET', `/api/events?since=${Math.max(0, (seq ?? 0) - HISTORY)}`),
  });
  const live = useEvents((s) => s.events);
  const employees = useEmployees().data;
  const inspector = useInspector();
  const people = useMemo(() => new Set((employees ?? []).map((e) => e.id)), [employees]);
  const simulated = useMemo(() => new Set((employees ?? []).filter((e) => SIMULATED_PROVIDERS.includes(e.provider)).map((e) => e.id)), [employees]);

  const rows = useMemo(() => {
    const bySeq = new Map<number, SimployeesEvent>();
    for (const e of [...(history.data?.events ?? []), ...live]) bySeq.set(e.seq, e);
    const out: { e: SimployeesEvent; row: FeedRow }[] = [];
    for (const e of [...bySeq.values()].sort((a, b) => b.seq - a.seq)) {
      if (employeeId && !involves(e, employeeId)) continue;
      const row = feedRow(e, name);
      if (row) out.push({ e, row: { ...row, simulated: !!e.simulated || simulated.has(actor(e)) } });
      if (out.length >= limit) break;
    }
    return out;
  }, [history.data, live, employeeId, name, limit, simulated]);

  if (!rows.length && history.isError) return <p role="alert" className="text-small text-danger">
    Activity unavailable. <button className="underline" onClick={() => void history.refetch()}>Retry</button>
  </p>;
  if (!rows.length && history.isLoading) return <p role="status" className="text-small text-muted">Loading activity…</p>;
  if (!rows.length) {
    return <p className="text-small text-muted">Nothing yet. Assign a task or send a message, and the work shows up here as it happens.</p>;
  }
  return (
    <ol aria-label={label} className="flex flex-col">
      {rows.map(({ e, row }) => {
        const k = KIND[row.kind];
        const Icon = k.icon;
        const who = actor(e);
        return (
          <li key={e.seq} className="flex gap-3 border-b border-line py-3 first:pt-0 last:border-b-0 last:pb-0">
            <span aria-hidden className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-sm border border-line-strong" style={{ color: k.color }}>
              <Icon className="size-3.5" />
            </span>
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <div className="flex items-baseline gap-2">
                <span className="text-label font-medium" style={{ color: k.color }}>{k.label}</span>
                {people.has(who) ? (
                  <button type="button" title={`Open ${name(who)}`} onClick={() => { onInspect?.(); inspector.open(who); }}
                    className="min-w-0 truncate rounded-sm text-left text-small font-medium text-ink underline-offset-4 hover:underline">{readable(row.title)}</button>
                ) : <span className="min-w-0 truncate text-small font-medium text-ink">{readable(row.title)}</span>}
                {row.simulated ? <SimulatedBadge /> : null}
                <time dateTime={e.ts} className="ml-auto shrink-0 font-mono text-label text-muted">{time(e.ts)}</time>
              </div>
              {row.body ? (
                <p className={row.kind === 'tool' ? 'break-all font-mono text-label text-ink-2' : 'whitespace-pre-wrap break-words text-small text-ink-2'}>{readable(row.body)}</p>
              ) : null}
              {onInspect && (e.type === 'task.created' || e.type === 'task.updated') && typeof e.payload.taskId === 'string' &&
                <Link className="self-start text-small text-action underline" onClick={onInspect}
                  to={'/deliverables?task=' + encodeURIComponent(e.payload.taskId)}>Review task</Link>}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
