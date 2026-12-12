import { feedRow } from '../activity/ActivityFeed';
import { describe, readable } from '../activity/describe';
import { useEffect, useMemo, useRef } from 'react';
import { Bot, Wrench, type LucideIcon } from 'lucide-react';
import type { SimployeesEvent } from '@simployees/shared';
import { useEmployeeEvents } from '../../lib/queries';
import { useEvents } from '../../lib/store';
import { Empty, time } from './ui';

type Kind = 'notice' | 'text' | 'call' | 'result' | 'error';
interface Line { seq: number; ts: string; kind: Kind; body: string }

const SOURCE: Record<Kind, { label: string; icon: LucideIcon; color: string }> = {
  text: { label: 'Agent text', icon: Bot, color: 'var(--feed-agent)' },
  call: { label: 'Tool call', icon: Wrench, color: 'var(--feed-tool)' },
  result: { label: 'Tool result', icon: Wrench, color: 'var(--feed-tool)' },
  notice: { label: 'Needs attention', icon: Bot, color: 'var(--danger)' },
  error: { label: 'Tool error', icon: Wrench, color: 'var(--danger)' },
};
const str = (v: unknown) => (typeof v === 'string' ? v : v === undefined || v === null ? '' : JSON.stringify(v));
const MAX = 80;

/** Turns events into lines; consecutive text chunks of one session read as one paragraph. */
export function liveLines(events: SimployeesEvent[], employeeId: string): Line[] {
  const out: (Line & { session?: string })[] = [];
  for (const e of events) {
    if (e.employeeId !== employeeId) continue;
    const p = e.payload;
    if (e.type === 'limits.hit' || (e.type === 'system.notice' && p.opId)) {
      const row = feedRow(e, () => 'Employee');
      if (row) out.push({ seq: e.seq, ts: e.ts, kind: 'notice', body: row.title + ' · ' + row.body });
    } else if (e.type === 'turn.text') {
      const last = out[out.length - 1];
      if (last?.kind === 'text' && last.session === e.sessionId) last.body += str(p.text);
      else out.push({ seq: e.seq, ts: e.ts, kind: 'text', body: str(p.text), session: e.sessionId });
    } else if (e.type === 'turn.tool_call') {
      out.push({ seq: e.seq, ts: e.ts, kind: 'call', body: `${str(p.name)} · ${readable(describe(p.args))}` });
    } else if (e.type === 'turn.tool_result') {
      out.push({ seq: e.seq, ts: e.ts, kind: p.ok ? 'result' : 'error', body: `${str(p.name)} · ${readable(describe(p.content))}` });
    }
  }
  return out.slice(-MAX);
}

export function LiveTab({ employeeId }: { employeeId: string }) {
  const history = useEmployeeEvents(employeeId);
  const live = useEvents((s) => s.events);
  const stale = useEvents((s) => s.stale);
  const lines = useMemo(() => {
    const bySeq = new Map<number, SimployeesEvent>();
    for (const e of [...(history.data?.events ?? []), ...live]) bySeq.set(e.seq, e);
    return liveLines([...bySeq.values()].sort((a, b) => a.seq - b.seq), employeeId);
  }, [history.data, live, employeeId]);
  const end = useRef<HTMLLIElement>(null);
  useEffect(() => { end.current?.scrollIntoView?.({ block: 'end' }); }, [lines.length]);

  return (
    <div className="flex flex-col gap-3">
      {stale ? <p role="status" className="text-small text-muted">Live updates are paused while the connection reconnects.</p> : null}
      {lines.length === 0 ? <Empty>Nothing streamed yet. When this employee works, its text and tool calls appear here as they happen.</Empty> : (
        <ol aria-label="Live output" className="flex flex-col">
          {lines.map((l) => {
            const s = SOURCE[l.kind];
            const Icon = s.icon;
            return (
              <li key={l.seq} className="flex gap-3 border-b border-line py-3 first:pt-0 last:border-b-0">
                <span aria-hidden className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-sm border border-line-strong" style={{ color: s.color }}><Icon className="size-3.5" /></span>
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <div className="flex items-baseline gap-2">
                    <span className="text-label font-medium" style={{ color: s.color }}>{s.label}</span>
                    <time dateTime={l.ts} className="ml-auto font-mono text-label text-muted">{time(l.ts)}</time>
                  </div>
                  <p className={l.kind === 'text' ? 'whitespace-pre-wrap break-words text-small text-ink' : 'break-all font-mono text-label text-ink-2'}>{readable(describe(l.body))}</p>
                </div>
              </li>
            );
          })}
          <li ref={end} aria-hidden className="h-0" />
        </ol>
      )}
    </div>
  );
}
