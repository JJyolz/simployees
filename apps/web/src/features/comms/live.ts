import type { QueryClient } from '@tanstack/react-query';
import type { SimployeesEvent } from '@simployees/shared';
import type { MessageView, ThreadDetail } from '../../lib/types';
import { commsKeys } from './useComms';

const THROTTLE_MS = 250;
const timers = new Map<string, ReturnType<typeof setTimeout>>();

/** Runs `fn` at most once per window per key, on the trailing edge, so a burst of events is one refetch. */
function throttled(key: string, fn: () => void) {
  if (timers.has(key)) return;
  timers.set(key, setTimeout(() => { timers.delete(key); fn(); }, THROTTLE_MS));
}

/**
 * Keeps the Communications caches current from the socket without refetching everything: a new message is
 * appended to the thread and channel it belongs to at once; one throttled refetch of just those (and the
 * channel and unread lists) follows, which also brings the parts the event does not carry (full body, attachments).
 */
export function handleCommsEvent(qc: QueryClient, e: SimployeesEvent): void {
  const p = e.payload;
  if (e.type === 'message.delivered') {
    const apply = (m: MessageView) => (m.id === p.messageId ? { ...m, deliveryStatus: 'delivered' as const } : m);
    qc.setQueryData<ThreadDetail>(commsKeys.thread(String(p.threadId)), (d) => d && { ...d, messages: d.messages.map(apply) });
    return;
  }
  if (e.type !== 'message.created') return;
  const m: MessageView = {
    id: String(p.messageId), threadId: String(p.threadId), channelId: String(p.channelId), senderId: String(p.senderId),
    recipientId: (p.recipientId as string | null) ?? null, type: p.type as MessageView['type'], priority: p.priority as MessageView['priority'],
    body: String(p.preview ?? ''), deliveryStatus: 'queued', createdAt: e.ts, hop: Number(p.hop ?? 0), attachments: [], simulated: !!e.simulated, pending: true,
  };
  const add = (list: MessageView[] | undefined) => (list && !list.some((x) => x.id === m.id) ? [...list, m] : list);
  qc.setQueryData<MessageView[]>(commsKeys.channel(m.channelId), add);
  qc.setQueryData<ThreadDetail>(commsKeys.thread(m.threadId), (d) => d && (d.messages.some((x) => x.id === m.id) ? d : { ...d, messages: [...d.messages, m] }));
  throttled(`t:${m.threadId}`, () => void qc.invalidateQueries({ queryKey: commsKeys.thread(m.threadId) }));
  throttled(`c:${m.channelId}`, () => void qc.invalidateQueries({ queryKey: commsKeys.channel(m.channelId) }));
  throttled('lists', () => {
    void qc.invalidateQueries({ queryKey: commsKeys.channels });
    void qc.invalidateQueries({ queryKey: commsKeys.unread });
    void qc.invalidateQueries({ queryKey: commsKeys.inbox });
  });
}
