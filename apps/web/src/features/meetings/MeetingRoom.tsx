import { useId, useState, type FormEvent } from 'react';
import { ArrowLeft, CheckCircle2, ListChecks } from 'lucide-react';
import { MEETING_TYPE_LABELS } from '@simployees/shared';
import { SimulatedBadge } from '../../components/SimulatedBadge';
import { Button } from '../../components/ui/button';
import { Panel } from '../../components/ui/panel';
import { Textarea } from '../../components/ui/field';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { useNames, useTasks } from '../../lib/queries';
import type { MeetingDetailView, MeetingTurnView } from '../../lib/types';
import { KIND, type FeedKind } from '../activity/ActivityFeed';
import { useInspector } from '../inspector/InspectorProvider';
import { StatusChip, useSimulated } from './status';
import { useActionItemToTask, useMeeting, useMeetingAction, type MeetingAction } from './useMeetings';

const time = (ts: string) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const turnKind = (t: MeetingTurnView): FeedKind => (t.kind === 'ceo' ? 'user' : t.kind === 'system' ? 'system' : 'agent');

function TurnRow({ t, simulated }: { t: MeetingTurnView; simulated: boolean }) {
  const name = useNames();
  const k = KIND[turnKind(t)];
  const Icon = k.icon;
  return (
    <li data-kind={t.kind} className="flex gap-3 border-b border-line py-3 last:border-b-0">
      <span aria-hidden className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-sm border border-line-strong" style={{ color: k.color }}>
        <Icon className="size-3.5" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex items-baseline gap-2">
          <span className="text-label font-medium" style={{ color: k.color }}>{k.label}</span>
          {t.kind === 'system' ? null : <span className="text-small font-medium text-ink">{name(t.speakerId)}</span>}
          {t.kind === 'agent' && simulated ? <SimulatedBadge /> : null}
          <span className="font-mono text-label text-muted">Round {t.round}</span>
          <time dateTime={t.ts} className="ml-auto shrink-0 font-mono text-label text-muted">{time(t.ts)}</time>
        </div>
        <p className={cn('whitespace-pre-wrap break-words text-read leading-relaxed', t.kind === 'system' ? 'text-muted' : 'text-ink-2')}>{t.text}</p>
      </div>
    </li>
  );
}

function Controls({ d, onError }: { d: MeetingDetailView; onError: (m: string | null) => void }) {
  const act = useMeetingAction(d.meeting.id);
  const s = d.meeting.status;
  const run = (action: MeetingAction) => act.mutate({ action }, { onSuccess: () => onError(null), onError: (e) => onError(e instanceof ApiError ? e.message : String(e)) });
  const btn = (action: MeetingAction, label: string, variant: 'primary' | 'secondary' | 'danger' = 'secondary') =>
    <Button key={action} size="sm" variant={variant} disabled={act.isPending} onClick={() => run(action)}>{label}</Button>;
  return (
    <div role="toolbar" aria-label="Meeting controls" className="flex flex-wrap gap-2">
      {s === 'scheduled' ? btn('start', 'Start', 'primary') : null}
      {s === 'running' ? btn('pause', 'Pause') : null}
      {s === 'paused' ? btn('resume', 'Resume', 'primary') : null}
      {s === 'running' || s === 'paused' ? btn('decide', 'Request decision') : null}
      {s === 'scheduled' || s === 'running' || s === 'paused' ? btn('end', 'End', 'danger') : null}
    </div>
  );
}

function CeoComposer({ id, disabled, onError }: { id: string; disabled: string | null; onError: (m: string | null) => void }) {
  const fid = useId();
  const [text, setText] = useState('');
  const act = useMeetingAction(id);
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    if (!text.trim() || act.isPending) return;
    act.mutate({ action: 'say', text: text.trim() }, {
      onSuccess: () => { setText(''); onError(null); },
      onError: (e) => onError(e instanceof ApiError ? e.message : String(e)),
    });
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-2 border-t border-line pt-4">
      <label htmlFor={fid} className="text-label font-medium text-ink-2">Speak in the meeting</label>
      <Textarea id={fid} value={text} onChange={(e) => setText(e.target.value)} maxLength={4000} disabled={!!disabled}
        placeholder={disabled ?? 'The next speaker reads this in the transcript.'} className="min-h-16"
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(e); } }} />
      <div className="flex justify-end"><Button type="submit" size="sm" disabled={!!disabled || !text.trim() || act.isPending}>Say</Button></div>
    </form>
  );
}

function List({ title, items, empty }: { title: string; items: string[]; empty: string }) {
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-label font-medium text-muted">{title}</h3>
      {items.length ? <ul className="flex list-disc flex-col gap-1 pl-5 text-read text-ink-2">{items.map((x, i) => <li key={i}>{x}</li>)}</ul>
        : <p className="text-small text-muted">{empty}</p>}
    </div>
  );
}

function Results({ d }: { d: MeetingDetailView }) {
  const { meeting: m } = d;
  const name = useNames();
  const tasks = useTasks().data ?? [];
  const inspector = useInspector();
  const toTask = useActionItemToTask(m.id);
  const [error, setError] = useState<string | null>(null);
  if (!m.summary) {
    return <Panel title="Results"><p className="text-read text-muted">{m.status === 'failed' ? `No results: ${m.endReason ?? 'the meeting failed'}.` : 'Nothing was said, so there is no summary.'}</p></Panel>;
  }
  const s = m.summary;
  return (
    <Panel title="Results" actions={m.summaryParseFailed ? <span className="text-label text-[var(--act-awaiting-approval)]">The chair's reply was not valid JSON; shown as written</span> : null}>
      <div className="flex flex-col gap-5">
        <div className="flex flex-col gap-2">
          <h3 className="text-label font-medium text-muted">Summary</h3>
          <p className="whitespace-pre-wrap text-read leading-relaxed text-ink">{s.summary}</p>
        </div>
        <List title="Decisions" items={s.decisions} empty="No decisions recorded." />
        <List title="Unresolved disagreements" items={s.disagreements} empty="None recorded." />
        <div className="flex flex-col gap-2">
          <h3 className="text-label font-medium text-muted">Action items</h3>
          {s.actionItems.length ? (
            <ul aria-label="Action items" className="flex flex-col">
              {s.actionItems.map((a, i) => {
                const task = a.taskId ? tasks.find((t) => t.id === a.taskId) : undefined;
                return (
                  <li key={i} className="flex items-center gap-3 border-b border-line py-2 last:border-b-0">
                    <ListChecks aria-hidden className="size-4 shrink-0 text-muted" />
                    <span className="min-w-0 flex-1 text-body text-ink">{a.title}<span className="text-small text-muted"> · owner {a.ownerName || 'not named'}</span></span>
                    {a.taskId ? (
                      <button type="button" className="inline-flex items-center gap-1.5 text-small text-[var(--act-completed)] underline-offset-4 hover:underline"
                        onClick={() => task?.assigneeId && inspector.open(task.assigneeId)} title="Open the owner's tasks">
                        <CheckCircle2 aria-hidden className="size-4" />Task created{task?.assigneeId ? ` for ${name(task.assigneeId)}` : ''}
                      </button>
                    ) : (
                      <Button size="sm" disabled={toTask.isPending} aria-label={`Create task: ${a.title}`}
                        onClick={() => toTask.mutate(i, { onSuccess: () => setError(null), onError: (e) => setError(e instanceof ApiError ? e.message : String(e)) })}>
                        Create task
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : <p className="text-small text-muted">No action items.</p>}
          {error ? <p role="alert" className="text-small text-danger">{error}</p> : null}
        </div>
      </div>
    </Panel>
  );
}

/** One meeting: live transcript, progress against its bounds, the CEO's controls and, at the end, the results. */
export function MeetingRoom({ id, onBack }: { id: string; onBack: () => void }) {
  const q = useMeeting(id);
  const name = useNames();
  const simulated = useSimulated(q.data?.meeting);
  const [error, setError] = useState<string | null>(null);
  const d = q.data;
  if (!d) {
    return <div className="mx-auto max-w-[1200px] px-4 py-6 min-[900px]:px-8 min-[900px]:py-10 text-read text-muted">{q.isError ? 'This meeting could not be loaded.' : 'Loading…'}</div>;
  }
  const m = d.meeting;
  const round = Math.min(m.currentRound, m.maxRounds);
  const speaking = m.status === 'running' && m.currentActivationId ? name(m.participants[m.nextIndex]) : null;
  const sayDisabled = ['scheduled', 'running', 'paused'].includes(m.status)
    ? d.budget.used >= d.budget.limit ? 'The message budget is used up.' : null
    : 'The meeting is over.';
  const finished = m.status === 'ended' || m.status === 'failed';

  return (
    <div className="mx-auto max-w-[1200px] px-4 py-6 min-[900px]:px-8 min-[900px]:py-10">
      <button type="button" onClick={onBack} className="mb-4 inline-flex items-center gap-1.5 text-small text-ink-2 hover:text-ink">
        <ArrowLeft aria-hidden className="size-4" />All meetings
      </button>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-2">
          <div className="flex items-center gap-3">
            <h1 className="text-h1">{m.title}</h1>
            <StatusChip status={m.status} />
            {simulated ? <SimulatedBadge /> : null}
          </div>
          <p className="text-small text-ink-2">{MEETING_TYPE_LABELS[m.type]} · chaired by {name(m.chairId)} · {m.participants.map((p) => name(p)).join(', ')}</p>
          <p className="max-w-[72ch] text-read text-ink-2">{m.objective}</p>
        </div>
        <Controls d={d} onError={setError} />
      </div>
      {error ? <p role="alert" className="mb-4 rounded-sm border border-[rgb(242_109_109/0.35)] bg-danger-soft px-3 py-2 text-small text-danger">{error}</p> : null}

      <div className={cn('grid gap-6', finished ? 'grid-cols-[minmax(0,1fr)_minmax(0,1fr)]' : 'grid-cols-[minmax(0,1fr)_300px]')}>
        <Panel title="Transcript" actions={speaking ? <span className="text-small text-[var(--act-meeting)]">{speaking} is speaking…</span> : null}>
          {d.turns.length
            ? <ol aria-label="Transcript" className="flex flex-col">{d.turns.map((t) => <TurnRow key={t.id} t={t} simulated={simulated} />)}</ol>
            : <p className="text-read text-muted">{m.status === 'scheduled' ? 'Start the meeting and the first participant speaks.' : 'Nothing said yet.'}</p>}
          {!finished ? <CeoComposer id={m.id} disabled={sayDisabled} onError={setError} /> : null}
        </Panel>
        {finished ? <Results d={d} /> : (
          <Panel title="Progress">
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-3 text-small">
              <dt className="text-muted">Round</dt><dd className="font-mono text-ink" aria-label="Round">{round} of {m.maxRounds}</dd>
              <dt className="text-muted">Messages</dt><dd className="font-mono text-ink" aria-label="Message budget">{d.budget.used} of {d.budget.limit}</dd>
              <dt className="text-muted">Time limit</dt><dd className="font-mono text-ink">{Math.round(m.timeoutMs / 60000)} min</dd>
              {m.endReason ? <><dt className="text-muted">Ending</dt><dd className="text-ink-2">{m.endReason}</dd></> : null}
            </dl>
            <div aria-hidden className="mt-4 h-1.5 overflow-hidden rounded-sm bg-surface-2">
              <div className="h-full bg-[var(--act-meeting)] transition-[width] duration-300 ease-ui" style={{ width: `${Math.min(100, (d.budget.used / d.budget.limit) * 100)}%` }} />
            </div>
          </Panel>
        )}
      </div>
    </div>
  );
}
