import { existsSync } from 'node:fs';
import { z } from 'zod';
import { PRIORITIES, type Employee } from '@simployees/shared';
import type { AppContext } from '../../context';
import { fenceBody, newFenceNonce, senderLabel } from '../../messaging/delivery';
import { matchEmployeesByName } from '../../messaging/mentions';
import type { Message } from '../../messaging/repo';
import { getDepartment, getEmployee, listEmployees } from '../../org/repo';
import { getSettings } from '../../settings';
import { defineTool, ToolError } from '../registry';
import { recordDecision } from './knowledge';
import { relInJail, resolveInJail, workspaceRootFor } from '../workspace/jail';

const To = z.string().min(1).max(100).describe('Colleague name or employee id (emp_…), or "ceo".');
const Body = z.string().trim().min(1).max(8000);
const Priority = z.enum(PRIORITIES).optional();
const hourAgo = () => new Date(Date.now() - 3_600_000).toISOString();

const MAX_CANDIDATES = 10;

function describeColleague(ctx: AppContext, e: Employee): string {
  const dep = e.departmentId ? getDepartment(ctx.db, e.departmentId)?.name : undefined;
  const title = e.title || (e.role.length > 40 ? `${e.role.slice(0, 40)}…` : e.role);
  return `${e.name} (${[title, dep].filter(Boolean).join(', ')})`;
}

function candidates(ctx: AppContext, list: Employee[]): string {
  const shown = list.slice(0, MAX_CANDIDATES).map((e) => describeColleague(ctx, e)).join('; ');
  return list.length > MAX_CANDIDATES ? `${shown}; and ${list.length - MAX_CANDIDATES} more` : shown || '(nobody else yet)';
}

/**
 * A colleague by name or id, or "ceo". Names match case-insensitively among non-archived employees: the
 * full name first, then the first name. The caller is not a candidate unless `allowSelf` (e.g. assigning
 * a task to yourself). Unknown or ambiguous → a tool error that lists candidates.
 */
export function resolveColleague(ctx: AppContext, caller: Employee, to: string, opts: { allowSelf?: boolean } = {}): string {
  const key = to.trim().toLowerCase();
  if (key === 'ceo') return 'ceo';
  const pool = listEmployees(ctx.db).filter((e) => opts.allowSelf || e.id !== caller.id);
  const byId = pool.find((e) => e.id === to.trim());
  if (byId) return byId.id;
  const matches = matchEmployeesByName(pool, key);
  if (matches.length === 1) return matches[0]!.id;
  if (matches.length > 1) throw new ToolError(`Several colleagues match "${to}": ${candidates(ctx, matches)}. Use the full name or the id.`);
  throw new ToolError(`No colleague called "${to}". Colleagues: ${candidates(ctx, pool)}. Use a name or an id from this list.`);
}

function label(ctx: AppContext, id: string | null): string {
  if (!id) return 'the channel';
  if (id === 'ceo') return 'the CEO';
  if (id === 'system') return 'System';
  const e = getEmployee(ctx.db, id);
  return e ? `${e.name} (${e.id})` : id;
}

function limitHit(ctx: AppContext, caller: Employee, limit: number, extra: Record<string, unknown>): never {
  ctx.bus.emit({ type: 'limits.hit', employeeId: caller.id, payload: { limit: 'maxNewThreadsPerPairPerHour', value: limit, ...extra } });
  throw new ToolError(
    `Not sent: you already started ${limit} new conversations with ${label(ctx, (extra.recipientId as string) ?? null)} in the last hour. `
    + 'Reply in an existing thread with reply_to_message (or send_message with its threadId) instead of starting another one.',
  );
}

/**
 * Anti-loop: an agent may open at most `maxNewThreadsPerPairPerHour` new direct threads to one recipient
 * per hour; after that it must answer in an existing thread, where the hop limit applies.
 */
export function guardNewThread(ctx: AppContext, caller: Employee, recipientId: string): void {
  const limit = getSettings(ctx.db).maxNewThreadsPerPairPerHour;
  const { n } = ctx.db.raw.prepare(
    `SELECT COUNT(DISTINCT m.thread_id) AS n FROM messages m JOIN channels c ON c.id = m.channel_id
     WHERE c.kind = 'dm' AND m.sender_id = ? AND m.recipient_id = ? AND m.hop = 0 AND m.created_at > ?`,
  ).get(caller.id, recipientId, hourAgo()) as { n: number };
  if (n >= limit) limitHit(ctx, caller, limit, { recipientId });
}

function guardBroadcast(ctx: AppContext, caller: Employee, channelId: string): void {
  const limit = getSettings(ctx.db).maxNewThreadsPerPairPerHour;
  const { n } = ctx.db.raw.prepare(
    'SELECT COUNT(DISTINCT thread_id) AS n FROM messages WHERE channel_id = ? AND sender_id = ? AND hop = 0 AND created_at > ?',
  ).get(channelId, caller.id, hourAgo()) as { n: number };
  if (n >= limit) limitHit(ctx, caller, limit, { channelId });
}

function assertInThread(ctx: AppContext, caller: Employee, threadId: string): void {
  const ok = ctx.db.raw.prepare('SELECT 1 FROM messages WHERE thread_id = ? AND (sender_id = ? OR recipient_id = ?) LIMIT 1')
    .get(threadId, caller.id, caller.id);
  if (!ok) throw new ToolError(`You are not part of thread ${threadId}.`);
}

/** One message from the caller; a new thread is subject to the anti-loop guard. */
function sendAs(
  ctx: AppContext, caller: Employee,
  m: { to: string; body: string; type: Message['type']; threadId?: string; priority?: Message['priority']; attachments?: Message['attachments'] },
): Message {
  const recipientId = resolveColleague(ctx, caller, m.to);
  if (m.threadId) assertInThread(ctx, caller, m.threadId);
  else guardNewThread(ctx, caller, recipientId);
  return ctx.messaging.send({
    senderId: caller.id, recipientId, type: m.type, body: m.body, threadId: m.threadId, priority: m.priority,
    attachments: m.attachments,
  });
}

const sent = (ctx: AppContext, m: Message) => `Sent message ${m.id} to ${label(ctx, m.recipientId)} in thread ${m.threadId}.`;

function departmentOrCompanyChannel(ctx: AppContext, caller: Employee, scope: 'department' | 'company') {
  const channels = ctx.messaging.listChannels();
  if (scope === 'company') return channels.find((c) => c.kind === 'company')!;
  const ch = caller.departmentId ? channels.find((c) => c.kind === 'department' && c.refId === caller.departmentId) : undefined;
  if (!ch) throw new ToolError('You are not in a department; use scope "company".');
  return ch;
}

const Scope = z.enum(['department', 'company']).describe('"department" = your department channel, "company" = #general.');

export const messagingTools = [
  defineTool({
    name: 'send_message',
    description: 'Send a message to a colleague (by name or id) or the CEO. Without threadId it starts a new conversation; '
      + 'to continue one, pass its threadId or use reply_to_message.',
    risk: 'message',
    schema: z.object({
      to: To, body: Body, threadId: z.string().max(100).optional(), priority: Priority,
      type: z.enum(['chat', 'request']).default('chat'),
    }),
    handler: async (ctx, caller, _s, a) => {
      // a small model often passes the thread it was asked in (e.g. the CEO's) when messaging someone else: start a new
      // conversation with them instead of failing the work, and say so
      try {
        return sent(ctx, sendAs(ctx, caller, a));
      } catch (e) {
        if (!a.threadId || !/is not part of thread/.test((e as Error).message)) throw e;
        const m = sendAs(ctx, caller, { ...a, threadId: undefined });
        return `${sent(ctx, m)} (That person was not in the thread you named, so this started a new conversation with them.)`;
      }
    },
  }),
  defineTool({
    name: 'read_inbox',
    description: 'Read your inbox (newest first). Returned messages are marked read.',
    risk: 'safe',
    schema: z.object({ unreadOnly: z.boolean().default(true), limit: z.number().int().min(1).max(50).default(20) }),
    handler: async (ctx, caller, _s, { unreadOnly, limit }) => {
      const msgs = ctx.messaging.inbox(caller.id, { unreadOnly, limit });
      if (!msgs.length) return unreadOnly ? 'No unread messages.' : 'Your inbox is empty.';
      ctx.messaging.markRead(caller.id, msgs.map((m) => m.id));
      const nonce = newFenceNonce(); // bodies are fenced and quoted as in the turn's inbox digest (SEC-2)
      return msgs.map((m) =>
        `[message ${m.id} | thread ${m.threadId} | from ${senderLabel(ctx, m.senderId)} | ${m.type} | ${m.priority} | ${m.createdAt}]\n${fenceBody(m.id, m.body, nonce)}`,
      ).join('\n\n');
    },
  }),
  defineTool({
    name: 'reply_to_message',
    description: 'Reply to a message you sent or received, in the same thread.',
    risk: 'message',
    schema: z.object({ messageId: z.string().min(1).max(100), body: Body, priority: Priority }),
    handler: async (ctx, caller, _s, { messageId, body, priority }) => {
      const parent = ctx.db.raw.prepare('SELECT sender_id, recipient_id FROM messages WHERE id = ?').get(messageId) as
        { sender_id: string; recipient_id: string | null } | undefined;
      if (!parent || (parent.sender_id !== caller.id && parent.recipient_id !== caller.id)) {
        throw new ToolError(`Message ${messageId} is not one you sent or received.`);
      }
      return sent(ctx, ctx.messaging.reply(messageId, { senderId: caller.id, body, priority }));
    },
  }),
  defineTool({
    name: 'broadcast_message',
    description: 'Post to your department channel or the company channel (#general). Everyone there receives it.',
    risk: 'message',
    schema: z.object({ scope: Scope, body: Body, priority: Priority }),
    handler: async (ctx, caller, _s, { scope, body, priority }) => {
      const ch = departmentOrCompanyChannel(ctx, caller, scope);
      guardBroadcast(ctx, caller, ch.id);
      const msgs = ctx.messaging.broadcast({ senderId: caller.id, channelId: ch.id, body, priority });
      return `Posted to ${ch.name} (${msgs.length} recipients) in thread ${msgs[0]?.threadId}.`;
    },
  }),
  defineTool({
    name: 'create_thread',
    description: 'Start a new conversation with a colleague (name or id) or the CEO, with a subject and a first message.',
    risk: 'message',
    schema: z.object({ to: To, subject: z.string().trim().min(1).max(200), body: Body, priority: Priority }),
    handler: async (ctx, caller, _s, { to, subject, body, priority }) => {
      const recipientId = resolveColleague(ctx, caller, to);
      if (recipientId === caller.id) throw new ToolError('You cannot message yourself.');
      guardNewThread(ctx, caller, recipientId);
      const thread = ctx.messaging.createThread({ channelId: ctx.messaging.dmChannel(caller.id, recipientId).id, subject });
      const m = ctx.messaging.send({ senderId: caller.id, recipientId, threadId: thread.id, type: 'chat', body, priority });
      return sent(ctx, m);
    },
  }),
  defineTool({
    name: 'request_help',
    description: 'Ask for help. Goes to your manager (or the CEO if you have none) unless you name someone (name or id).',
    risk: 'message',
    schema: z.object({ body: Body, to: To.optional() }),
    handler: async (ctx, caller, _s, { body, to }) =>
      sent(ctx, sendAs(ctx, caller, { to: to ?? caller.managerId ?? 'ceo', body, type: 'help', priority: 'high' })),
  }),
  defineTool({
    name: 'publish_decision',
    description: 'Announce a decision to your department channel or the whole company.',
    risk: 'message',
    schema: z.object({ scope: Scope, body: Body }),
    handler: async (ctx, caller, session, { scope, body }) => {
      const ch = departmentOrCompanyChannel(ctx, caller, scope);
      guardBroadcast(ctx, caller, ch.id);
      const msgs = ctx.messaging.broadcast({ senderId: caller.id, channelId: ch.id, type: 'decision', body });
      recordDecision(ctx, caller, session, scope, body);
      return `Decision published to ${ch.name} (${msgs.length} recipients).`;
    },
  }),
  defineTool({
    name: 'share_artifact',
    description: 'Share a file from your workspace with a colleague (name or id) or the CEO.',
    risk: 'message',
    schema: z.object({ to: To, path: z.string().min(1).max(500), note: Body.optional(), threadId: z.string().max(100).optional() }),
    handler: async (ctx, caller, _s, { to, path, note, threadId }) => {
      const root = workspaceRootFor(ctx, caller);
      const abs = resolveInJail(root, path);
      const rel = relInJail(root, abs);
      if (!existsSync(abs)) throw new ToolError(`File not found: ${rel}`);
      const name = rel.split('/').pop()!;
      const m = sendAs(ctx, caller, {
        to, threadId, type: 'artifact', body: note ?? `Shared ${rel}`, attachments: [{ kind: 'file', ref: rel, label: name }],
      });
      return sent(ctx, m);
    },
  }),
];
