import { z } from 'zod';
import { MESSAGE_TYPES, PRIORITIES, type Employee } from '@simployees/shared';
import { ApiError, invalid, keyReused, LimitError, notFound } from '../api/errors';
import type { AppContext } from '../context';
import { audit } from '../events/audit';
import { getEmployee, listDepartments, listEmployees } from '../org/repo';
import { getSettings } from '../settings';
import { deliver } from './delivery';
import {
  channelMembers, findByIdempotencyKey, findChannel, getChannel, getMessage, getThread, insertChannel, insertMessage,
  insertThread, listChannelRows, messagesWhere, now, searchMessages, threadHop,
  type Channel, type Message, type Thread,
} from './repo';

const id = z.string().min(1).max(100);
const AttachmentSchema = z.object({
  kind: z.enum(['file', 'artifact', 'task', 'url']), ref: z.string().min(1).max(2000), label: z.string().max(200).optional(),
}).strict();
const Common = {
  priority: z.enum(PRIORITIES).optional(),
  body: z.string().trim().min(1).max(8000),
  projectId: id.optional(),
  taskId: id.optional(),
  idempotencyKey: z.string().min(1).max(200).optional(),
  attachments: z.array(AttachmentSchema).max(20).optional(),
};

export const SendInputSchema = z.object({
  senderId: id, recipientId: id.optional(), channelId: id.optional(), threadId: id.optional(),
  parentMessageId: id.optional(), type: z.enum(MESSAGE_TYPES), ...Common,
}).strict();
export type SendInput = z.input<typeof SendInputSchema>;

export const BroadcastInputSchema = z.object({
  senderId: id, channelId: id, type: z.enum(MESSAGE_TYPES).default('broadcast'), ...Common,
}).strict();
export type BroadcastInput = z.input<typeof BroadcastInputSchema>;

export type ReplyInput = Omit<SendInput, 'recipientId' | 'channelId' | 'threadId' | 'parentMessageId' | 'type'> & {
  type?: SendInput['type'];
};

type LimitKind = 'hops' | 'thread_messages';
const SUBJECT_CHARS = 80;
const PREVIEW_CHARS = 200;
const isExempt = (senderId: string) => senderId === 'ceo' || senderId === 'system';
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'department';

/**
 * Persistent company messaging. Every message lives in a thread in a channel. Sends are validated,
 * checked against the loop limits, stored, audited, announced and then handed to delivery.
 */
export class MessagingService {
  constructor(private ctx: AppContext) {}

  /** `workflowRunId` tags a message the server sends for a workflow run; an employee's messages inherit their running activation's run. */
  send(input: SendInput, opts: { workflowRunId?: string } = {}): Message {
    return this.finish(this.store(SendInputSchema.parse(input), opts.workflowRunId));
  }

  /**
   * Several sends as one unit: `prepare` runs inside the transaction (it may create the thread) and returns the
   * messages to store. If any one fails validation, nothing is stored. Events and deliveries happen after commit.
   */
  sendAtomic(prepare: () => SendInput[]): Message[] {
    const stored = this.ctx.db.tx(() => prepare().map((i) => this.store(SendInputSchema.parse(i))));
    return stored.map((s) => this.finish(s));
  }

  /** Validates and stores one message; no events and no delivery (see `finish`). */
  private store(v: z.output<typeof SendInputSchema>, workflowRunId?: string): { msg: Message; fresh: boolean; rejected: boolean } {
    const { db } = this.ctx;
    if (!v.recipientId) throw invalid('recipientId is required; use a broadcast to post to a channel');
    if (v.idempotencyKey) {
      const existing = findByIdempotencyKey(db, v.senderId, v.idempotencyKey);
      if (existing) {
        // the CEO's key names one message; system senders reuse keys on purpose (one notice per block)
        if (v.senderId === 'ceo' && (existing.body !== v.body || existing.recipientId !== v.recipientId)) throw keyReused();
        if (existing.deliveryStatus === 'rejected') throw invalid(`recipient ${existing.recipientId} cannot receive messages`);
        return { msg: existing, fresh: false, rejected: false };
      }
    }
    this.checkSender(v.senderId);
    const recipient = this.checkRecipient(v.recipientId, v.senderId);

    const parent = v.parentMessageId ? getMessage(db, v.parentMessageId) : undefined;
    if (v.parentMessageId && !parent) throw notFound('parent message');
    let thread = v.threadId ? getThread(db, v.threadId) : parent && getThread(db, parent.threadId);
    if (v.threadId && !thread) throw notFound('thread');
    if (parent && thread && parent.threadId !== thread.id) throw invalid('parentMessageId is not in threadId');
    if (v.channelId && thread && v.channelId !== thread.channelId) throw invalid('channelId does not match the thread');
    if (v.channelId && !thread && !getChannel(db, v.channelId)) throw notFound('channel');
    this.checkWritable(getChannel(db, thread?.channelId ?? v.channelId ?? ''));
    // a thread only carries messages between its own people (system notices to the CEO excepted)
    if (thread && v.senderId !== 'system') this.checkThreadRecipient(thread, v.recipientId);

    // Hops are counted per thread, not per parent, so an agent cannot dodge an exhausted thread by
    // answering an older message. Only a CEO message starts a fresh count; system notices keep it.
    const base = thread ? threadHop(db, thread.id) : undefined;
    const exempt = isExempt(v.senderId);
    const hop = v.senderId === 'ceo' ? 0 : v.senderId === 'system' ? (base ?? 0) : base === undefined ? 0 : base + 1;
    if (thread && !exempt) this.checkLimits(thread, hop, v.senderId, v.recipientId);
    // on top of the thread limits: a workflow run's message budget (refused once it is spent)
    const runId = this.ctx.workflows?.admitMessage(v.senderId, workflowRunId) ?? null;

    const rejected = recipient?.status === 'archived';
    const msg = db.tx(() => {
      thread ??= insertThread(db, {
        channelId: v.channelId ?? this.dmChannel(v.senderId, v.recipientId!).id,
        subject: v.body.slice(0, SUBJECT_CHARS), projectId: v.projectId, taskId: v.taskId,
      });
      return insertMessage(db, {
        threadId: thread.id, channelId: thread.channelId, senderId: v.senderId, recipientId: v.recipientId!,
        type: v.type, priority: v.priority ?? 'normal', body: v.body, projectId: v.projectId ?? thread.projectId,
        taskId: v.taskId ?? thread.taskId, hop, idempotencyKey: v.idempotencyKey ?? null,
        deliveryStatus: rejected ? 'rejected' : 'queued', attachments: v.attachments ?? [], workflowRunId: runId,
      });
    });
    return { msg, fresh: true, rejected };
  }

  /** Announces a stored message and hands it to delivery. */
  private finish(s: { msg: Message; fresh: boolean; rejected: boolean }): Message {
    const { msg } = s;
    if (!s.fresh) return msg;
    this.record(msg);
    if (s.rejected) {
      this.ctx.bus.emit({
        type: 'message.failed', employeeId: msg.recipientId!,
        payload: { messageId: msg.id, threadId: msg.threadId, reason: 'recipient is archived' },
      });
      throw invalid(`recipient ${msg.recipientId} is archived and cannot receive messages`);
    }
    return deliver(this.ctx, msg);
  }

  /**
   * Records a message in a channel thread without addressing anyone: no inbox, no delivery, no activation.
   * Meetings use it to show their transcript in Communications; the meeting itself decides who speaks next.
   */
  post(input: { channelId: string; threadId: string; senderId: string; body: string; type: Message['type'] }): Message {
    const { db } = this.ctx;
    const msg = db.tx(() => insertMessage(db, {
      threadId: input.threadId, channelId: input.channelId, senderId: input.senderId, recipientId: null, type: input.type,
      priority: 'normal', body: input.body, projectId: null, taskId: null, hop: 0, idempotencyKey: null,
      deliveryStatus: 'delivered', attachments: [],
    }));
    this.record(msg);
    return msg;
  }

  /** Answers a message: the recipient is the other party of the parent message, in the same thread. */
  reply(messageId: string, input: ReplyInput): Message {
    const parent = getMessage(this.ctx.db, messageId);
    if (!parent) throw notFound('message');
    const recipientId = parent.senderId === input.senderId ? parent.recipientId : parent.senderId;
    if (!recipientId || recipientId === 'system') throw invalid('this message cannot be replied to');
    return this.send({ ...input, type: input.type ?? 'reply', recipientId, parentMessageId: parent.id });
  }

  /** Posts to a channel: one message per member (except the sender) in one new thread, all at hop 0. */
  broadcast(input: BroadcastInput): Message[] {
    const v = BroadcastInputSchema.parse(input);
    const { db } = this.ctx;
    const channel = getChannel(db, v.channelId);
    if (!channel) throw notFound('channel');
    this.checkWritable(channel);
    if (v.idempotencyKey) {
      const prefix = `bc:${v.idempotencyKey}:`;
      const existing = messagesWhere(db, 'sender_id = ? AND substr(idempotency_key, 1, ?) = ?', [v.senderId, prefix.length, prefix]);
      if (existing.length && v.senderId === 'ceo' && existing.some((m) => m.body !== v.body || m.channelId !== v.channelId)) throw keyReused();
      if (existing.length) return existing;
    }
    this.checkSender(v.senderId);
    const members = this.members(channel).filter((m) => m !== v.senderId);
    if (!members.length) throw invalid('the channel has no other members');
    const runId = this.ctx.workflows?.admitMessage(v.senderId, undefined, members.length) ?? null;
    const msgs = db.tx(() => {
      const thread = insertThread(db, {
        channelId: channel.id, subject: v.body.slice(0, SUBJECT_CHARS), projectId: v.projectId, taskId: v.taskId,
      });
      return members.map((recipientId) => insertMessage(db, {
        threadId: thread.id, channelId: channel.id, senderId: v.senderId, recipientId, type: v.type,
        priority: v.priority ?? 'normal', body: v.body, projectId: v.projectId ?? null, taskId: v.taskId ?? null, hop: 0,
        idempotencyKey: v.idempotencyKey ? `bc:${v.idempotencyKey}:${recipientId}` : null, deliveryStatus: 'queued',
        attachments: v.attachments ?? [], workflowRunId: runId,
      }));
    });
    for (const m of msgs) this.record(m);
    return msgs.map((m) => deliver(this.ctx, m));
  }

  createThread(input: { channelId: string; subject: string; projectId?: string; taskId?: string }): Thread {
    const channel = getChannel(this.ctx.db, input.channelId);
    if (!channel) throw notFound('channel');
    this.checkWritable(channel);
    return insertThread(this.ctx.db, { ...input, subject: input.subject.trim().slice(0, SUBJECT_CHARS) });
  }

  /** Newest first. `ceo` is the CEO's inbox. Rejected messages never reach an inbox. */
  inbox(recipientId: string, opts: { unreadOnly?: boolean; limit?: number } = {}): Message[] {
    if (recipientId !== 'ceo' && !getEmployee(this.ctx.db, recipientId)) throw notFound('employee');
    const where = `recipient_id = ? AND delivery_status != 'rejected'${opts.unreadOnly ? ' AND read_at IS NULL' : ''}`;
    return messagesWhere(this.ctx.db, where, [recipientId], 'DESC', opts.limit ?? 100);
  }

  /** Marks the recipient's own messages read; returns how many changed. */
  markRead(recipientId: string, ids: string[]): number {
    const r = this.ctx.db.raw.prepare(
      `UPDATE messages SET delivery_status = 'read', read_at = ?
       WHERE recipient_id = ? AND read_at IS NULL AND delivery_status IN ('queued', 'delivered')
         AND id IN (SELECT value FROM json_each(?))`,
    ).run(now(), recipientId, JSON.stringify(ids));
    return Number(r.changes);
  }

  search(q: string, opts: { channelId?: string } = {}): Message[] {
    return searchMessages(this.ctx.db, q, opts.channelId);
  }

  /** All channels; the company channel #general and one channel per department are created on demand. */
  listChannels(): Channel[] {
    const { db } = this.ctx;
    if (!findChannel(db, 'company', null)) insertChannel(db, '#general', 'company', null);
    for (const dep of listDepartments(db)) {
      if (findChannel(db, 'department', dep.id)) continue;
      const name = `#${slug(dep.name)}`;
      insertChannel(db, findChannel(db, 'department', null, name) ? `${name}-${dep.id.slice(4, 12)}` : name, 'department', dep.id);
    }
    return listChannelRows(db);
  }

  channelMessages(channelId: string, limit = 200): Message[] {
    if (!getChannel(this.ctx.db, channelId)) throw notFound('channel');
    return messagesWhere(this.ctx.db, 'channel_id = ?', [channelId], 'ASC', limit);
  }

  thread(threadId: string): { thread: Thread; messages: Message[] } {
    const thread = getThread(this.ctx.db, threadId);
    if (!thread) throw notFound('thread');
    return { thread, messages: messagesWhere(this.ctx.db, 'thread_id = ?', [threadId], 'ASC', 1000) };
  }

  // ---- internals --------------------------------------------------------------------------

  private checkSender(senderId: string): void {
    if (isExempt(senderId)) return;
    const e = getEmployee(this.ctx.db, senderId);
    if (!e) throw notFound('sender');
    if (e.status === 'archived') throw invalid('an archived employee cannot send messages');
  }

  private checkWritable(channel: Channel | undefined): void {
    if (channel?.archivedAt) throw new ApiError(409, 'conflict', 'this team was archived; its channel is read-only');
    if (channel?.kind === 'meeting') throw new ApiError(409, 'conflict', 'a meeting channel shows the meeting; speak in the meeting room instead');
  }

  private checkRecipient(recipientId: string, senderId: string): Employee | undefined {
    if (recipientId === senderId) throw invalid('cannot send a message to yourself');
    if (recipientId === 'ceo') return undefined;
    if (recipientId === 'system') throw invalid('system cannot receive messages');
    const e = getEmployee(this.ctx.db, recipientId);
    if (!e) throw notFound('recipient');
    return e;
  }

  private checkThreadRecipient(thread: Thread, recipientId: string): void {
    const channel = getChannel(this.ctx.db, thread.channelId);
    if (channel && this.members(channel).includes(recipientId)) return;
    const inThread = this.ctx.db.raw.prepare(
      'SELECT 1 FROM messages WHERE thread_id = ? AND (sender_id = ? OR recipient_id = ?) LIMIT 1',
    ).get(thread.id, recipientId, recipientId);
    if (!inThread) throw invalid(`recipient ${recipientId} is not part of thread ${thread.id}; start a new conversation instead`);
  }

  private checkLimits(thread: Thread, hop: number, senderId: string, recipientId: string): void {
    const s = getSettings(this.ctx.db);
    const hit: { kind: LimitKind; limit: number } | undefined =
      thread.messageCount >= s.maxMessagesPerThread ? { kind: 'thread_messages', limit: s.maxMessagesPerThread }
        : hop > s.maxThreadHops ? { kind: 'hops', limit: s.maxThreadHops }
          : undefined;
    if (!hit) return;
    this.ctx.bus.emit({
      type: 'limits.hit', employeeId: senderId.startsWith('emp_') ? senderId : undefined,
      payload: { threadId: thread.id, kind: hit.kind, limit: hit.limit, senderId, recipientId },
    });
    const what = hit.kind === 'hops' ? `${hit.limit} reply hops` : `${hit.limit} messages`;
    this.send({
      senderId: 'system', recipientId: 'ceo', threadId: thread.id, type: 'system', priority: 'high',
      // one notice per block: a CEO message in the thread opens a new block epoch
      idempotencyKey: `limit:${hit.kind}:${thread.id}:${this.latestCeoMessageId(thread.id) ?? 'none'}`,
      body: `Thread "${thread.subject}" (${thread.id}) reached its limit of ${what}. `
        + `A message from ${this.name(senderId)} to ${this.name(recipientId)} was blocked. `
        + 'Read the thread and reply there to decide how the work continues.',
    });
    throw new LimitError(
      `Not sent: this thread reached its limit of ${what}. The CEO has been notified. Stop replying in this thread and wait for the CEO.`,
    );
  }

  private record(m: Message): void {
    audit(this.ctx.db, m.senderId, 'message.send', m.id, {
      recipientId: m.recipientId, threadId: m.threadId, channelId: m.channelId, type: m.type, hop: m.hop,
      deliveryStatus: m.deliveryStatus,
    });
    const employeeId = [m.senderId, m.recipientId].find((x) => x?.startsWith('emp_')) ?? undefined;
    this.ctx.bus.emit({
      type: 'message.created', employeeId,
      payload: {
        messageId: m.id, threadId: m.threadId, channelId: m.channelId, senderId: m.senderId, recipientId: m.recipientId,
        type: m.type, priority: m.priority, hop: m.hop, preview: m.body.slice(0, PREVIEW_CHARS),
      },
    });
  }

  private members(channel: Channel): string[] {
    const { db } = this.ctx;
    if (channel.kind === 'company') return listEmployees(db).map((e) => e.id);
    if (channel.kind === 'department') return listEmployees(db).filter((e) => e.departmentId === channel.refId).map((e) => e.id);
    return channelMembers(db, channel.id).filter((m) => m === 'ceo' || getEmployee(db, m)?.status !== 'archived');
  }

  /** The direct-message channel of two parties, created on demand. */
  dmChannel(a: string, b: string): Channel {
    const pair = [a, b].sort();
    const name = `dm:${pair.join(':')}`;
    return findChannel(this.ctx.db, 'dm', null, name) ?? insertChannel(this.ctx.db, name, 'dm', null, pair);
  }

  private latestCeoMessageId(threadId: string): string | undefined {
    const r = this.ctx.db.raw.prepare(
      "SELECT id FROM messages WHERE thread_id = ? AND sender_id = 'ceo' ORDER BY rowid DESC LIMIT 1",
    ).get(threadId) as { id: string } | undefined;
    return r?.id;
  }

  private name(who: string): string {
    if (who === 'ceo') return 'the CEO';
    return getEmployee(this.ctx.db, who)?.name ?? who;
  }
}
