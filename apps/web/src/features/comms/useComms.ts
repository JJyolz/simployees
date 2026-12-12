import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../lib/api';
import type { ChannelView, MessageView, PostResult, ThreadDetail } from '../../lib/types';

export const commsKeys = {
  channels: ['comms', 'channels'] as const,
  channel: (id: string) => ['comms', 'channel', id] as const,
  thread: (id: string) => ['comms', 'thread', id] as const,
  unread: ['comms', 'unread'] as const,
  inbox: ['comms', 'ceo-inbox'] as const,
  search: (q: string) => ['comms', 'search', q] as const,
};

export const useChannels = () => useQuery({ queryKey: commsKeys.channels, queryFn: () => api<ChannelView[]>('GET', '/api/channels') });
export const useChannelMessages = (id: string | null) =>
  useQuery({ queryKey: commsKeys.channel(id ?? ''), enabled: !!id, queryFn: () => api<MessageView[]>('GET', `/api/channels/${id}/messages?limit=500`) });
export const useThread = (id: string | null) =>
  useQuery({ queryKey: commsKeys.thread(id ?? ''), enabled: !!id, queryFn: () => api<ThreadDetail>('GET', `/api/threads/${id}`) });
export const useUnread = () =>
  useQuery({ queryKey: commsKeys.unread, queryFn: () => api<MessageView[]>('GET', '/api/inbox/ceo?unreadOnly=true&limit=500') });
export const useCeoInbox = () =>
  useQuery({ queryKey: commsKeys.inbox, queryFn: () => api<MessageView[]>('GET', '/api/inbox/ceo?limit=100') });
export const useSearch = (q: string) =>
  useQuery({ queryKey: commsKeys.search(q), enabled: q.trim().length > 0, queryFn: () => api<MessageView[]>('GET', `/api/messages/search?q=${encodeURIComponent(q.trim())}`) });

export interface PostInput { body: string; channelId?: string; threadId?: string; recipientId?: string; to?: string[] }

/** The CEO posts. @mentions in the body are resolved by the server; its warnings come back in the result. */
export function usePost(onDone: (r: PostResult) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: PostInput) => api<PostResult | MessageView>('POST', '/api/messages', v).then((r): PostResult => {
      const out = 'messages' in r ? r : { messages: [r] };
      const first = out.messages[0];
      return { ...out, threadId: out.threadId ?? first?.threadId, channelId: out.channelId ?? first?.channelId };
    }),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: commsKeys.channels });
      for (const m of r.messages) {
        void qc.invalidateQueries({ queryKey: commsKeys.thread(m.threadId) });
        void qc.invalidateQueries({ queryKey: commsKeys.channel(m.channelId) });
      }
      onDone(r);
    },
  });
}

export const postError = (e: unknown) => (e instanceof ApiError ? e.message : e instanceof Error ? e.message : String(e));

export function useMarkRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (ids: string[]) => api('POST', '/api/inbox/ceo/read', { ids }),
    onSettled: () => qc.invalidateQueries({ queryKey: commsKeys.unread }),
  });
}
