import { Paperclip } from 'lucide-react';
import { SIMULATED_PROVIDERS, SimulatedBadge } from '../../components/SimulatedBadge';
import { cn } from '../../lib/cn';
import type { MessageView } from '../../lib/types';
import { KIND, type FeedKind } from '../activity/ActivityFeed';

/** user = the CEO, system = server notices, tool = an agent reporting a tool result, agent = an employee speaking. */
export function messageKind(m: Pick<MessageView, 'senderId' | 'type'>): FeedKind {
  if (m.senderId === 'ceo') return 'user';
  if (m.senderId === 'system' || m.type === 'system') return 'system';
  return 'agent';
}

const time = (ts: string) => new Date(ts).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

function Attachments({ items }: { items: NonNullable<MessageView['attachments']> }) {
  return (
    <ul aria-label="Attachments" className="mt-1 flex flex-wrap gap-2">
      {items.map((a, i) => {
        const text = a.label || a.ref;
        const chip = 'inline-flex h-6 max-w-[28ch] items-center gap-1.5 rounded-sm border border-line-strong px-2 text-label text-ink-2';
        return (
          <li key={`${a.kind}:${a.ref}:${i}`}>
            {a.kind === 'url' && /^https?:\/\//.test(a.ref)
              ? <a href={a.ref} target="_blank" rel="noreferrer" className={cn(chip, 'hover:text-ink')}><Paperclip aria-hidden className="size-3 shrink-0" /><span className="truncate">{text}</span></a>
              : <span className={chip} title={a.ref}><Paperclip aria-hidden className="size-3 shrink-0" /><span className="shrink-0 text-muted">{a.kind}</span><span className="truncate">{text}</span></span>}
          </li>
        );
      })}
    </ul>
  );
}

/** One message in a thread or the inbox. Same kind styling as the activity feed. */
export function MessageRow({ m, name, simulatedIds, onOpenSender, children }: {
  m: MessageView; name: (id: string | null | undefined) => string; simulatedIds?: ReadonlySet<string>;
  onOpenSender?: (employeeId: string) => void; children?: React.ReactNode;
}) {
  const kind = messageKind(m);
  const k = KIND[kind];
  const Icon = k.icon;
  const simulated = m.simulated || simulatedIds?.has(m.senderId);
  return (
    <li data-kind={kind} data-pending={m.pending ? 'true' : undefined} className={cn('flex gap-3 border-b border-line py-3 last:border-b-0', m.pending && 'opacity-70')}>
      <span aria-hidden className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-sm border border-line-strong" style={{ color: k.color }}>
        <Icon className="size-3.5" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex items-baseline gap-2">
          <span className="text-label font-medium" style={{ color: k.color }}>{k.label}</span>
          <span className="min-w-0 truncate text-small font-medium text-ink">
            {onOpenSender && m.senderId.startsWith('emp_')
              ? <button type="button" title={`Open ${name(m.senderId)}`} onClick={() => onOpenSender(m.senderId)} className="rounded-sm underline-offset-4 hover:underline">{name(m.senderId)}</button>
              : name(m.senderId)}
            {m.recipientId ? ` → ${name(m.recipientId)}` : ''}
          </span>
          {simulated ? <SimulatedBadge /> : null}
          {m.pending ? <span className="text-label text-muted">updating…</span> : null}
          {m.deliveryStatus === 'failed' || m.deliveryStatus === 'rejected' ? <span className="text-label text-danger">not delivered</span> : null}
          {m.deliveryStatus === 'queued' && !m.pending ? <span className="text-label text-muted" title="In the inbox; read at the employee's next turn">waiting</span> : null}
          {m.deliveryStatus === 'cancelled' ? <span className="text-label text-muted" title="The turn handling it was stopped by the CEO">cancelled by Stop</span> : null}
          <time dateTime={m.createdAt} className="ml-auto shrink-0 font-mono text-label text-muted">{time(m.createdAt)}</time>
        </div>
        <p className="whitespace-pre-wrap break-words text-small text-ink-2">{m.body}</p>
        {m.attachments?.length ? <Attachments items={m.attachments} /> : null}
        {children}
      </div>
    </li>
  );
}
