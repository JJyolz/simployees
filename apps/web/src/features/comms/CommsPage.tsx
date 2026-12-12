import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Inbox, MessagesSquare, Search } from 'lucide-react';
import { parseMentions } from '@simployees/shared';
import { PageHeader } from '../../components/PageHeader';
import { SIMULATED_PROVIDERS } from '../../components/SimulatedBadge';
import { Button } from '../../components/ui/button';
import { EmptyState } from '../../components/ui/empty-state';
import { Input } from '../../components/ui/field';
import { cn } from '../../lib/cn';
import { useEmployees, useNames, useOrgData } from '../../lib/queries';
import type { ChannelView, MessageView } from '../../lib/types';
import { useInspector } from '../inspector/InspectorProvider';
import { CeoInbox } from './CeoInbox';
import { channelLabel, groupChannels, threadsOf, unreadByChannel } from './channels';
import { Composer } from './Composer';
import { MessageRow } from './MessageRow';
import { postError, useChannelMessages, useChannels, useMarkRead, usePost, useSearch, useThread, useUnread } from './useComms';

type View = { kind: 'inbox' } | { kind: 'channel'; id: string } | { kind: 'search' };
const SEARCH_DELAY = 300;

function Count({ n }: { n: number }) {
  return n > 0 ? <span aria-label={`${n} unread`} className="ml-auto inline-flex h-5 min-w-5 items-center justify-center rounded-sm bg-action px-1.5 font-mono text-label font-medium text-action-ink">{n}</span> : null;
}

const NAV_ITEM = 'flex w-full items-center gap-2 rounded-sm px-3 py-2 text-left text-small transition-colors duration-150';

export function CommsPage() {
  const name = useNames();
  const inspector = useInspector();
  const employees = useEmployees().data ?? [];
  const { departments } = useOrgData();
  const channels = useChannels();
  const unread = useUnread();
  const markRead = useMarkRead();
  const [view, setView] = useState<View>({ kind: 'inbox' });
  const [threadId, setThreadId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [notice, setNotice] = useState<{ tone: 'warn' | 'error'; text: string } | null>(null);
  useEffect(() => { const t = setTimeout(() => setDebounced(query.trim()), SEARCH_DELAY); return () => clearTimeout(t); }, [query]);

  const simulatedIds = useMemo(() => new Set(employees.filter((e) => SIMULATED_PROVIDERS.includes(e.provider)).map((e) => e.id)), [employees]);
  const counts = useMemo(() => unreadByChannel(unread.data ?? []), [unread.data]);
  const groups = useMemo(() => groupChannels(channels.data ?? [], name, departments), [channels.data, name, departments]);
  const channel: ChannelView | undefined = view.kind === 'channel' ? channels.data?.find((c) => c.id === view.id) : undefined;
  const channelId = view.kind === 'channel' ? view.id : null;
  const messages = useChannelMessages(channelId);
  const thread = useThread(threadId);
  const search = useSearch(view.kind === 'search' ? debounced : '');
  const ceoUnread = (unread.data ?? []).length;

  // Opening a channel marks what was waiting for the CEO there as read (once per message).
  const marked = useRef(new Set<string>());
  useEffect(() => {
    if (!channelId) return;
    const ids = (unread.data ?? []).filter((m) => m.channelId === channelId && !marked.current.has(m.id)).map((m) => m.id);
    if (!ids.length) return;
    ids.forEach((i) => marked.current.add(i));
    markRead.mutate(ids);
  }, [channelId, unread.data, markRead]);

  const post = usePost((r) => {
    setNotice(r.warnings?.length ? { tone: 'warn', text: r.warnings.join(' ') } : null);
    if (!threadId && r.threadId && r.channelId) { setView({ kind: 'channel', id: r.channelId }); setThreadId(r.threadId); }
  });

  const choose = (v: View) => { setView(v); setThreadId(null); setNotice(null); };
  const jump = (m: MessageView) => { setView({ kind: 'channel', id: m.channelId }); setThreadId(m.threadId); setQuery(''); };

  const agentOnly = channel?.kind === 'dm' && !channel.name.split(':').includes('ceo');
  const disabledReason = channel?.archivedAt ? 'This team was archived, so its channel is read-only.'
    : channel?.kind === 'meeting' ? 'This channel shows a meeting transcript. Speak in the meeting room on the Meetings page.'
    : agentOnly ? 'This is a conversation between employees. You can read it, but only they can write in it. Mention someone from the inbox to talk to them yourself.' : null;

  const send = (body: string) => {
    setNotice(null);
    const named = parseMentions(body, { employees, departments });
    const resolved = named.employeeIds.length + named.departmentIds.length > 0;
    const msgs = thread.data?.messages ?? [];
    if (threadId && !resolved) {
      const them = [...msgs].reverse().find((m) => m.senderId.startsWith('emp_'))?.senderId ?? [...msgs].reverse().find((m) => m.recipientId?.startsWith('emp_'))?.recipientId;
      if (!them) { setNotice({ tone: 'error', text: 'Say who this is for with @Name.' }); return; }
      post.mutate({ body, threadId, recipientId: them }, { onError: (e) => setNotice({ tone: 'error', text: postError(e) }) });
      return;
    }
    post.mutate({ body, ...(threadId ? { threadId, channelId: channelId ?? undefined } : channelId ? { channelId } : {}) },
      { onError: (e) => setNotice({ tone: 'error', text: postError(e) }) });
  };

  const title = view.kind === 'inbox' ? 'CEO inbox' : view.kind === 'search' ? 'Search results' : channel ? channelLabel(channel, name, departments) : 'Channel';
  const threads = useMemo(() => threadsOf(messages.data ?? []), [messages.data]);
  const subjectOf = (id: string) => thread.data?.thread.id === id ? thread.data.thread.subject : threads.find((t) => t.threadId === id)?.first.body ?? '';

  return (
    <div className="mx-auto flex h-full max-w-[1400px] flex-col px-8 py-8">
      <PageHeader title="Communications" lead="Everything your employees say to each other and to you. You can read every channel." />
      <div className="grid min-h-0 flex-1 grid-cols-1 grid-rows-[minmax(0,11rem)_minmax(0,1fr)] overflow-hidden min-[900px]:grid-cols-[17rem_minmax(0,1fr)] min-[900px]:grid-rows-1 rounded-md border border-line bg-surface">
        <nav aria-label="Channels" className="flex min-h-0 flex-col gap-3 overflow-y-auto border-b border-line bg-bg-sunken p-3 min-[900px]:border-b-0 min-[900px]:border-r">
          <div className="relative">
            <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
            <Input aria-label="Search messages" type="search" value={query} placeholder="Search messages" className="pl-9"
              onChange={(e) => { setQuery(e.target.value); if (e.target.value.trim()) { setView({ kind: 'search' }); setThreadId(null); } else if (view.kind === 'search') choose({ kind: 'inbox' }); }} />
          </div>
          <button type="button" aria-current={view.kind === 'inbox' ? 'page' : undefined} onClick={() => choose({ kind: 'inbox' })}
            className={cn(NAV_ITEM, view.kind === 'inbox' ? 'bg-surface-2 text-ink' : 'text-ink-2 hover:bg-surface hover:text-ink')}>
            <Inbox aria-hidden className="size-4" />CEO inbox
          </button>
          {groups.map((g) => (
            <section key={g.group} aria-label={g.group} className="flex flex-col gap-0.5">
              <h2 className="px-3 pb-1 text-label font-medium text-muted">{g.group}</h2>
              {g.channels.map((c) => (
                <button key={c.id} type="button" aria-current={channelId === c.id ? 'page' : undefined} onClick={() => choose({ kind: 'channel', id: c.id })}
                  className={cn(NAV_ITEM, channelId === c.id ? 'bg-surface-2 text-ink' : 'text-ink-2 hover:bg-surface hover:text-ink')}>
                  <span className="truncate">{c.label}</span>
                  {c.archivedAt ? <span className="text-label text-muted">archived</span> : null}
                  <Count n={counts[c.id] ?? 0} />
                </button>
              ))}
            </section>
          ))}
          {!channels.isLoading && !groups.length ? <p className="px-3 text-small text-muted">No channels yet.</p> : null}
        </nav>

        <div className="flex min-h-0 min-w-0 flex-col">
          <header className="flex items-center gap-3 border-b border-line px-5 py-3">
            {threadId ? <button type="button" aria-label="Back to threads" onClick={() => setThreadId(null)} className="btn inline-flex size-8 items-center justify-center rounded-sm text-ink-2 hover:bg-surface-2 hover:text-ink"><ArrowLeft className="size-4" aria-hidden /></button> : null}
            <h2 className="min-w-0 truncate text-h3">{threadId ? subjectOf(threadId) || title : title}</h2>
            {view.kind === 'inbox' && ceoUnread > 0 ? (
              <>
                <Count n={ceoUnread} />
                <Button size="sm" variant="quiet" className="ml-auto" onClick={() => markRead.mutate((unread.data ?? []).map((m) => m.id))}>Mark all read</Button>
              </>
            ) : null}
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {view.kind === 'inbox' ? <CeoInbox onOpenSender={inspector.open} simulatedIds={simulatedIds} /> : null}
            {view.kind === 'search' ? (
              !debounced ? <p className="p-5 text-small text-muted">Type to search every message.</p>
                : search.isLoading ? <p className="p-5 text-small text-muted">Searching…</p>
                  : !search.data?.length ? <p className="p-5 text-small text-muted">No message matches “{debounced}”.</p>
                    : (
                      <ul aria-label="Search results" className="px-5">
                        {search.data.map((m) => (
                          <MessageRow key={m.id} m={m} name={name} simulatedIds={simulatedIds}>
                            <button type="button" onClick={() => jump(m)} className="mt-1 w-fit rounded-sm text-label text-ink-2 underline underline-offset-4 hover:text-ink">
                              Open in {channelLabel(channels.data?.find((c) => c.id === m.channelId) ?? ({ name: '', kind: 'dm' } as ChannelView), name, departments) || 'channel'}
                            </button>
                          </MessageRow>
                        ))}
                      </ul>
                    )
            ) : null}
            {view.kind === 'channel' && !threadId ? (
              messages.isLoading ? <p className="p-5 text-small text-muted">Loading…</p>
                : !threads.length ? <p className="p-5 text-small text-muted">Nothing here yet.</p>
                  : (
                    <ul aria-label="Threads" className="px-2 py-2">
                      {threads.map((t) => (
                        <li key={t.threadId}>
                          <button type="button" onClick={() => setThreadId(t.threadId)}
                            className="flex w-full flex-col gap-0.5 rounded-sm px-3 py-3 text-left transition-colors duration-150 hover:bg-surface-2">
                            <span className="truncate text-small font-medium text-ink">{t.first.body.split('\n')[0]}</span>
                            <span className="truncate text-label text-muted">
                              {t.count} {t.count === 1 ? 'message' : 'messages'} · last from {name(t.last.senderId)}: {t.last.body.slice(0, 80)}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )
            ) : null}
            {view.kind === 'channel' && threadId ? (
              thread.isLoading ? <p className="p-5 text-small text-muted">Loading…</p>
                : thread.isError ? <p role="alert" className="p-5 text-small text-danger">Could not load this thread.</p>
                  : <ol aria-label="Thread messages" className="px-5">{thread.data!.messages.map((m) => <MessageRow key={m.id} m={m} name={name} simulatedIds={simulatedIds} onOpenSender={inspector.open} />)}</ol>
            ) : null}
            {view.kind === 'channel' && !channel && !channels.isLoading ? (
              <div className="p-5"><EmptyState icon={MessagesSquare} title="That channel is gone">Pick another one from the list.</EmptyState></div>
            ) : null}
          </div>
          {notice ? <p role={notice.tone === 'error' ? 'alert' : 'status'} className={cn('border-t border-line px-5 py-2 text-small', notice.tone === 'error' ? 'text-danger' : 'text-[var(--act-rate-limited)]')}>{notice.text}</p> : null}
          {view.kind !== 'search' ? (
            <Composer onSend={send} pending={post.isPending} disabledReason={disabledReason}
              label={threadId ? 'Reply in this thread' : 'Message'}
              placeholder={view.kind === 'inbox' ? 'Message someone: @Alex review the authentication system' : undefined} />
          ) : null}
        </div>
      </div>
    </div>
  );
}
