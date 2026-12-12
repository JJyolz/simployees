import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../../context';
import { invalid } from '../errors';

const Query = z.object({ since: z.string().max(40).optional() }).strict();
const WINDOW_MS = 12 * 3_600_000;
type Row = Record<string, any>;

/**
 * P1: the morning report. A read-only summary of what was actually recorded: what waits for the CEO, what is blocked
 * or was escalated, calls held as uncertain, finished work with its verification, who is stopped, and what was spent
 * since `since` (default: the last 12 hours). Lists that describe the present (approvals, waiting and blocked tasks,
 * uncertain calls, stopped people) are current; the others are limited to the window. Every entry carries its id.
 */
export function reportRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/reports/morning', async (req) => {
    const q = Query.parse(req.query);
    const since = q.since ?? new Date(Date.now() - WINDOW_MS).toISOString();
    if (!Number.isFinite(Date.parse(since))) throw invalid('since must be an ISO date and time, e.g. 2026-12-12T00:00:00.000Z');
    return morningReport(ctx, since, new Date().toISOString());
  });
}

/** The morning report for [since, until] (P1 item 22 also stores one when an overnight run ends). */
export function morningReport(ctx: AppContext, since: string, until: string) {
  {
    const all = (sql: string, ...p: (string | number)[]) => ctx.db.raw.prepare(sql).all(...p) as Row[];
    const names = new Map(all('SELECT id, name FROM employees').map((r) => [r.id as string, r.name as string]));
    const who = (id: string | null) => ({ employeeId: id, employeeName: id ? names.get(id) ?? id : null });
    const task = (t: Row) => ({ id: t.id, title: t.title, status: t.status, ...who(t.assignee_id), projectId: t.project_id, updatedAt: t.updated_at, verification: ctx.tasks.verification(t.id) });
    return {
      window: { since, until },
      approvals: all("SELECT id, employee_id, kind, summary, created_at FROM approvals WHERE status = 'pending' ORDER BY created_at")
        .map((a) => ({ id: a.id, ...who(a.employee_id), kind: a.kind, summary: a.summary, createdAt: a.created_at })),
      tasks: {
        completed: all("SELECT * FROM tasks WHERE status = 'completed' AND updated_at >= ? ORDER BY updated_at", since).map(task),
        failed: all("SELECT * FROM tasks WHERE status = 'failed' AND updated_at >= ? ORDER BY updated_at", since).map(task),
        awaitingApproval: all("SELECT * FROM tasks WHERE status = 'awaiting_approval' ORDER BY updated_at").map(task),
        blocked: all("SELECT * FROM tasks WHERE status IN ('blocked', 'waiting') ORDER BY updated_at").map(task),
      },
      limits: all("SELECT seq, ts, employee_id, payload FROM events WHERE type = 'limits.hit' AND ts >= ? ORDER BY seq", since).map((e) => {
        const p = JSON.parse(e.payload) as Row;
        return { seq: e.seq, at: e.ts, ...who(e.employee_id), limit: p.limit, reason: p.reason ?? null, taskId: p.taskId ?? null, activationId: p.activationId ?? null };
      }),
      escalations: all(
        "SELECT id, body, created_at FROM messages WHERE recipient_id = 'ceo' AND sender_id = 'system' AND priority IN ('high', 'urgent') AND type = 'system' AND created_at >= ? ORDER BY created_at",
        since,
      ).map((m) => ({ messageId: m.id, body: m.body, at: m.created_at })),
      uncertain: all("SELECT id, employee_id, activation_id, name, args, started_at FROM tool_ops WHERE status = 'uncertain' ORDER BY rowid")
        .map((o) => ({ opId: o.id, ...who(o.employee_id), activationId: o.activation_id, tool: o.name, args: JSON.parse(o.args), startedAt: o.started_at })),
      stopped: all(
        `SELECT e.id FROM employees e WHERE e.status <> 'archived' AND (SELECT s.status FROM sessions s WHERE s.employee_id = e.id AND s.ended_at IS NULL
           ORDER BY s.started_at DESC, s.rowid DESC LIMIT 1) = 'stopped' ORDER BY e.created_at, e.rowid`,
      ).map((e) => ({ employeeId: e.id as string, employeeName: names.get(e.id) ?? e.id })),
      spend: (() => {
        const r = all('SELECT COALESCE(SUM(cost_usd), 0) AS c, COUNT(*) AS n FROM usage WHERE ts >= ?', since)[0]!;
        return { costUsd: Math.round(r.c * 1e6) / 1e6, turns: r.n };
      })(),
    };
  }
}
