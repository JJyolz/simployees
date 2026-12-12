import { newId, type DeliveryStatus, type MessageType, type Priority } from '@simployees/shared';
import type { Db } from '../db/db';

export type ChannelKind = 'company' | 'department' | 'project' | 'dm' | 'group' | 'meeting';
export interface Attachment { kind: 'file' | 'artifact' | 'task' | 'url'; ref: string; label?: string }

export interface Channel { id: string; name: string; kind: ChannelKind; refId: string | null; createdAt: string; archivedAt?: string | null }

export interface Thread {
  id: string; channelId: string; subject: string; rootMessageId: string | null; projectId: string | null;
  taskId: string | null; messageCount: number; maxHop: number; createdAt: string;
}

export interface Message {
  id: string; threadId: string; channelId: string; senderId: string; recipientId: string | null;
  type: MessageType; priority: Priority; body: string; projectId: string | null; taskId: string | null;
  hop: number; idempotencyKey: string | null; deliveryStatus: DeliveryStatus; attempts: number;
  attachments: Attachment[]; simulated: boolean; createdAt: string; deliveredAt: string | null; readAt: string | null;
}

type Row = Record<string, any>;
export const now = () => new Date().toISOString();

const toChannel = (r: Row): Channel => ({ id: r.id, name: r.name, kind: r.kind, refId: r.ref_id, createdAt: r.created_at, archivedAt: r.archived_at ?? null });

const toThread = (r: Row): Thread => ({
  id: r.id, channelId: r.channel_id, subject: r.subject, rootMessageId: r.root_message_id, projectId: r.project_id,
  taskId: r.task_id, messageCount: r.message_count, maxHop: r.max_hop, createdAt: r.created_at,
});

export const toMessage = (r: Row): Message => ({
  id: r.id, threadId: r.thread_id, channelId: r.channel_id, senderId: r.sender_id, recipientId: r.recipient_id,
  type: r.type, priority: r.priority, body: r.body, projectId: r.project_id, taskId: r.task_id, hop: r.hop,
  idempotencyKey: r.idempotency_key, deliveryStatus: r.delivery_status, attempts: r.attempts,
  attachments: JSON.parse(r.attachments), simulated: !!r.simulated, createdAt: r.created_at,
  deliveredAt: r.delivered_at, readAt: r.read_at,
});

// ---- channels ---------------------------------------------------------------------------

export function getChannel(db: Db, id: string): Channel | undefined {
  const r = db.raw.prepare('SELECT * FROM channels WHERE id = ?').get(id) as Row | undefined;
  return r && toChannel(r);
}

export function findChannel(db: Db, kind: ChannelKind, refId: string | null, name?: string): Channel | undefined {
  const r = (name !== undefined
    ? db.raw.prepare('SELECT * FROM channels WHERE name = ?').get(name)
    : db.raw.prepare('SELECT * FROM channels WHERE kind = ? AND ref_id IS ? ORDER BY rowid LIMIT 1').get(kind, refId)) as Row | undefined;
  return r && toChannel(r);
}

export function insertChannel(db: Db, name: string, kind: ChannelKind, refId: string | null, members: string[] = []): Channel {
  const c: Channel = { id: newId('chn'), name, kind, refId, createdAt: now() };
  db.tx(() => {
    db.raw.prepare('INSERT INTO channels (id, name, kind, ref_id, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(c.id, c.name, c.kind, c.refId, c.createdAt);
    const add = db.raw.prepare('INSERT OR IGNORE INTO channel_members (channel_id, member_id) VALUES (?, ?)');
    for (const m of members) add.run(c.id, m);
  });
  return c;
}

export function listChannelRows(db: Db): Channel[] {
  return (db.raw.prepare('SELECT * FROM channels ORDER BY created_at, rowid').all() as Row[]).map(toChannel);
}

export function channelMembers(db: Db, channelId: string): string[] {
  return (db.raw.prepare('SELECT member_id FROM channel_members WHERE channel_id = ? ORDER BY rowid').all(channelId) as Row[])
    .map((r) => r.member_id);
}

// ---- threads ----------------------------------------------------------------------------

export function getThread(db: Db, id: string): Thread | undefined {
  const r = db.raw.prepare('SELECT * FROM threads WHERE id = ?').get(id) as Row | undefined;
  return r && toThread(r);
}

export function insertThread(
  db: Db, t: { channelId: string; subject: string; projectId?: string | null; taskId?: string | null },
): Thread {
  const id = newId('thr');
  db.raw.prepare('INSERT INTO threads (id, channel_id, subject, project_id, task_id, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, t.channelId, t.subject, t.projectId ?? null, t.taskId ?? null, now());
  return getThread(db, id)!;
}

// ---- messages ---------------------------------------------------------------------------

export function getMessage(db: Db, id: string): Message | undefined {
  const r = db.raw.prepare('SELECT * FROM messages WHERE id = ?').get(id) as Row | undefined;
  return r && toMessage(r);
}

export function findByIdempotencyKey(db: Db, senderId: string, key: string): Message | undefined {
  const r = db.raw.prepare('SELECT * FROM messages WHERE sender_id = ? AND idempotency_key = ?').get(senderId, key) as Row | undefined;
  return r && toMessage(r);
}

/**
 * The thread's current hop: the highest hop of the agent and CEO messages since the CEO last wrote in it
 * (system notices and rejected messages do not count). Undefined when nothing counts yet.
 */
export function threadHop(db: Db, threadId: string): number | undefined {
  const r = db.raw.prepare(
    `SELECT MAX(hop) AS h FROM messages
     WHERE thread_id = ? AND sender_id != 'system' AND delivery_status != 'rejected'
       AND rowid >= COALESCE((SELECT MAX(rowid) FROM messages WHERE thread_id = ? AND sender_id = 'ceo'), 0)`,
  ).get(threadId, threadId) as { h: number | null };
  return r.h ?? undefined;
}

export type NewMessage = Omit<Message, 'id' | 'attempts' | 'simulated' | 'createdAt' | 'deliveredAt' | 'readAt'> & { workflowRunId?: string | null };

/** Inserts the message and updates its thread's counters (root, count, max hop). Run inside a transaction. */
export function insertMessage(db: Db, m: NewMessage): Message {
  const id = newId('msg');
  db.raw.prepare(
    `INSERT INTO messages (id, thread_id, channel_id, sender_id, recipient_id, type, priority, body, project_id, task_id,
       hop, idempotency_key, delivery_status, attachments, created_at, workflow_run_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, m.threadId, m.channelId, m.senderId, m.recipientId, m.type, m.priority, m.body, m.projectId, m.taskId,
    m.hop, m.idempotencyKey, m.deliveryStatus, JSON.stringify(m.attachments), now(), m.workflowRunId ?? null);
  db.raw.prepare(
    `UPDATE threads SET message_count = message_count + 1, max_hop = MAX(max_hop, ?),
       root_message_id = COALESCE(root_message_id, ?) WHERE id = ?`,
  ).run(m.hop, id, m.threadId);
  return getMessage(db, id)!;
}

export function messagesWhere(db: Db, where: string, params: (string | number | null)[], order = 'ASC', limit = 200): Message[] {
  return (db.raw.prepare(`SELECT * FROM messages WHERE ${where} ORDER BY created_at ${order}, rowid ${order} LIMIT ?`)
    .all(...params, limit) as Row[]).map(toMessage);
}

/** Quotes every word so user text is never parsed as FTS5 query syntax; null when there is nothing to search for. */
export function ftsMatch(q: string, join: 'AND' | 'OR' = 'AND'): string | null {
  const words = q.split(/\s+/).map((w) => w.replace(/"/g, '')).filter(Boolean);
  return words.length ? words.map((w) => `"${w}"`).join(join === 'AND' ? ' ' : ' OR ') : null;
}

export function searchMessages(db: Db, q: string, channelId?: string, limit = 50): Message[] {
  const match = ftsMatch(q);
  if (!match) return [];
  return (db.raw.prepare(
    `SELECT m.* FROM messages_fts f JOIN messages m ON m.rowid = f.rowid
     WHERE messages_fts MATCH ? AND (? IS NULL OR m.channel_id = ?) ORDER BY rank LIMIT ?`,
  ).all(match, channelId ?? null, channelId ?? null, limit) as Row[]).map(toMessage);
}
