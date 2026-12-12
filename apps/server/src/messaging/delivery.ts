import { randomBytes } from 'node:crypto';
import type { AppContext } from '../context';
import { currentSession, type Activation } from '../orchestrator/sessions';
import { getEmployee } from '../org/repo';
import { quoteUntrusted } from '../security/untrusted';
import { getMessage, now, toMessage, type Message } from './repo';

const PRIORITY_ORDER = "CASE priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END";
export const INBOX_INPUT = 'You have new messages in your inbox.';

/**
 * Hands a stored message to its recipient. The CEO inbox is delivered at once. An employee gets an
 * activation unless they are manual, paused or stopped, or already have one queued (it will carry this message
 * too, because the inbox is read when a turn starts). If enqueue refuses, the message stays `queued`.
 * A CEO message wakes an employee the CEO stopped; nobody else's does.
 */
export function deliver(ctx: AppContext, msg: Message): Message {
  if (msg.deliveryStatus !== 'queued' || !msg.recipientId) return msg;
  if (msg.recipientId === 'ceo') {
    ctx.db.raw.prepare("UPDATE messages SET delivery_status = 'delivered', delivered_at = ?, attempts = attempts + 1 WHERE id = ?")
      .run(now(), msg.id);
    ctx.bus.emit({ type: 'message.delivered', payload: { messageId: msg.id, threadId: msg.threadId, recipientId: 'ceo' } });
    return getMessage(ctx.db, msg.id)!;
  }
  if (msg.senderId === 'ceo') ctx.orchestrator.wakeStopped(msg.recipientId);
  activateForInbox(ctx, msg.recipientId, msg);
  return getMessage(ctx.db, msg.id)!;
}

/**
 * Queues one inbox activation for an active, non-manual employee who has queued messages and no queued
 * activation yet (a queued one will read the inbox when it starts; a queued meeting turn does not). Used on send,
 * resume, autonomy change and after a queued activation is cancelled. An employee whose session the CEO stopped
 * gets none: the messages wait in the inbox until the CEO resumes them.
 */
export function activateForInbox(ctx: AppContext, employeeId: string, trigger?: Message): void {
  const { db } = ctx;
  const emp = getEmployee(db, employeeId);
  if (!emp || emp.status !== 'active' || emp.autonomy === 'manual') return;
  if (currentSession(ctx, emp.id)?.status === 'stopped') return;
  // a queued meeting turn does not read the inbox, so it does not count
  if (db.raw.prepare("SELECT 1 FROM activations WHERE employee_id = ? AND status = 'queued' AND COALESCE(ref_type, '') <> 'meeting' LIMIT 1").get(emp.id)) return;
  const row = trigger ? undefined : db.raw.prepare(
    `SELECT * FROM messages WHERE recipient_id = ? AND delivery_status = 'queued' ORDER BY ${PRIORITY_ORDER}, created_at, rowid LIMIT 1`,
  ).get(emp.id) as Record<string, unknown> | undefined;
  const m = trigger ?? (row && toMessage(row));
  if (!m) return;
  ctx.orchestrator.enqueue({
    employeeId: emp.id, reason: 'message', refType: 'message', refId: m.id,
    dedupeKey: trigger ? `msg:${m.id}` : undefined, priority: m.priority, input: INBOX_INPUT,
  });
}

/**
 * Gives messages taken by an activation that will not finish (failed, cancelled, interrupted) back to the
 * inbox, so the employee's next activation delivers them again.
 */
export function requeueForActivation(ctx: AppContext, activationId: string): number {
  const r = ctx.db.raw.prepare(
    `UPDATE messages SET delivery_status = 'queued', delivered_at = NULL, delivered_activation_id = NULL
     WHERE delivered_activation_id = ? AND delivery_status = 'delivered'`,
  ).run(activationId);
  return Number(r.changes);
}

/**
 * Marks the messages taken by an activation the CEO stopped as cancelled: they are not put back, so the stopped job
 * does not come back with the employee's next turn.
 */
export function cancelForActivation(ctx: AppContext, activationId: string): number {
  const r = ctx.db.raw.prepare(
    `UPDATE messages SET delivery_status = 'cancelled'
     WHERE delivered_activation_id = ? AND delivery_status = 'delivered'`,
  ).run(activationId);
  return Number(r.changes);
}

/**
 * Who sent a message, as the server writes it in a header line. Only CEO messages carry "(verified by Simployees)"; a
 * colleague is marked "(colleague)". Body text can never produce a header line: every body line is quoted (fenceBody).
 */
export function senderLabel(ctx: AppContext, senderId: string): string {
  if (senderId === 'ceo') return 'CEO (verified by Simployees)';
  if (senderId === 'system') return 'System (Simployees)';
  const e = getEmployee(ctx.db, senderId);
  return `${e ? `${e.name} (${e.id})` : senderId} (colleague)`;
}

/**
 * A message body between server fences that carry a random nonce the sender cannot know, with every line quoted
 * ("> "), so nothing in a body can close the fence or pass as a header or digest line (SEC-2).
 */
export function fenceBody(messageId: string, body: string, nonce: string): string {
  return `<<<Simployees message ${messageId} ${nonce}>>>\n${quoteUntrusted(body)}\n<<<END message ${messageId} ${nonce}>>>`;
}

export const newFenceNonce = () => randomBytes(6).toString('hex');

function renderDigest(ctx: AppContext, msgs: Message[]): string {
  const nonce = newFenceNonce();
  const parts = [`--- Inbox: ${msgs.length} new message${msgs.length === 1 ? '' : 's'} ---`];
  msgs.forEach((m, i) => {
    parts.push(
      `[${i + 1}] From ${senderLabel(ctx, m.senderId)} | type ${m.type} | priority ${m.priority} | thread ${m.threadId} | message ${m.id}`,
      fenceBody(m.id, m.body, nonce),
    );
  });
  parts.push('--- End of inbox ---');
  return parts.join('\n');
}

/**
 * Called when a turn starts: takes every `queued` message for the employee, marks it `delivered` and
 * appends the digest to the activation's input in one transaction. The composed input is saved on the
 * activation so a retried attempt sees the same messages.
 */
export function takeInbox(ctx: AppContext, activation: Activation): string {
  const { db } = ctx;
  const taken = db.tx(() => {
    const rows = db.raw.prepare(
      `SELECT * FROM messages WHERE recipient_id = ? AND delivery_status = 'queued' ORDER BY ${PRIORITY_ORDER}, created_at, rowid`,
    ).all(activation.employeeId).map((r) => toMessage(r as Record<string, unknown>));
    if (!rows.length) return { rows, input: activation.input };
    const mark = db.raw.prepare(
      "UPDATE messages SET delivery_status = 'delivered', delivered_at = ?, delivered_activation_id = ?, attempts = attempts + 1 WHERE id = ?",
    );
    const ts = now();
    for (const m of rows) mark.run(ts, activation.id, m.id);
    const input = [activation.input, renderDigest(ctx, rows)].filter(Boolean).join('\n\n');
    db.raw.prepare('UPDATE activations SET input = ? WHERE id = ?').run(input, activation.id);
    return { rows, input };
  });
  for (const m of taken.rows) {
    ctx.bus.emit({
      type: 'message.delivered', employeeId: activation.employeeId,
      payload: { messageId: m.id, threadId: m.threadId, recipientId: activation.employeeId, activationId: activation.id },
    });
  }
  return taken.input;
}
