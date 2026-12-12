import type { ChannelView, MessageView } from '../../lib/types';

type Names = (id: string | null | undefined) => string;

export const GROUP_ORDER = ['Company', 'Departments', 'Projects', 'Teams', 'Direct messages', 'Meetings'] as const;
export type GroupName = (typeof GROUP_ORDER)[number];

/** `dm:ceo:emp_1` and `group:ceo:emp_1:emp_2` carry their members in the name. */
const members = (c: ChannelView) => c.name.split(':').slice(1);

/** A name people can read: a DM is the other person (or "Ada and Ben" between two agents), a channel keeps its #name. */
export function channelLabel(c: ChannelView, name: Names, departments: { id: string; name: string }[] = []): string {
  // a department channel is named for its department: the stored name can carry an id suffix (the default "General" department shares #general's name)
  if (c.kind === 'department') return departments.find((d) => d.id === c.refId)?.name ?? c.name;
  if (c.kind === 'dm' || (c.kind === 'group' && c.name.startsWith('group:'))) {
    const others = members(c).filter((m) => m !== 'ceo');
    return others.map((m) => name(m)).join(', ') || c.name;
  }
  return c.name;
}

export function groupOf(c: ChannelView): GroupName {
  switch (c.kind) {
    case 'company': return 'Company';
    case 'department': return 'Departments';
    case 'project': return 'Projects';
    case 'meeting': return 'Meetings';
    case 'dm': return 'Direct messages';
    default: return c.name.startsWith('group:') ? 'Direct messages' : 'Teams';
  }
}

/** Channels in the fixed section order, each section sorted by label; empty sections are left out. */
export function groupChannels(channels: ChannelView[], name: Names, departments: { id: string; name: string }[] = []): { group: GroupName; channels: (ChannelView & { label: string })[] }[] {
  return GROUP_ORDER.map((group) => ({
    group,
    channels: channels.filter((c) => groupOf(c) === group).map((c) => ({ ...c, label: channelLabel(c, name, departments) }))
      .sort((a, b) => a.label.localeCompare(b.label)),
  })).filter((g) => g.channels.length);
}

/** Messages the CEO has not read, counted per channel. */
export function unreadByChannel(unread: MessageView[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const m of unread) out[m.channelId] = (out[m.channelId] ?? 0) + 1;
  return out;
}

/** Messages grouped into their threads, threads ordered by their newest message (newest first). */
export function threadsOf(messages: MessageView[]): { threadId: string; first: MessageView; last: MessageView; count: number }[] {
  const by = new Map<string, MessageView[]>();
  for (const m of messages) by.set(m.threadId, [...(by.get(m.threadId) ?? []), m]);
  return [...by.entries()]
    .map(([threadId, list]) => ({ threadId, first: list[0]!, last: list[list.length - 1]!, count: list.length }))
    .sort((a, b) => b.last.createdAt.localeCompare(a.last.createdAt));
}
