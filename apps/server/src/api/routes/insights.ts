import type { FastifyInstance } from 'fastify';
import { USAGE_KINDS, type UsageKind } from '@simployees/shared';
import type { AppContext } from '../../context';
import { getEmployee } from '../../org/repo';
import { notFound } from '../errors';

type Row = Record<string, any>;
interface Sum { turns: number; inputTokens: number | null; outputTokens: number | null; costUsd: number | null }

const add = (a: number | null, b: number | null) => (b === null ? a : (a ?? 0) + b);
const empty = (): Sum => ({ turns: 0, inputTokens: null, outputTokens: null, costUsd: null });
const plus = (s: Sum, r: Row): Sum => ({
  turns: s.turns + r.turns, inputTokens: add(s.inputTokens, r.input), outputTokens: add(s.outputTokens, r.output), costUsd: add(s.costUsd, r.cost),
});

/** Read-only numbers for the Agent Inspector. Usage kinds are never added together. */
export function insightRoutes(app: FastifyInstance, ctx: AppContext): void {
  const must = (req: { params: unknown }) => {
    const id = (req.params as { id: string }).id;
    if (!getEmployee(ctx.db, id)) throw notFound('employee');
    return id;
  };

  app.get('/api/employees/:id/usage', async (req) => {
    const id = must(req);
    const rows = ctx.db.raw.prepare(
      `SELECT session_id AS sessionId, kind, COUNT(*) AS turns, SUM(input_tokens) AS input, SUM(output_tokens) AS output, SUM(cost_usd) AS cost
       FROM usage WHERE employee_id = ? GROUP BY session_id, kind ORDER BY MIN(ts) DESC`,
    ).all(id) as Row[];
    const totals = Object.fromEntries(USAGE_KINDS.map((k) => [k, empty()])) as Record<UsageKind, Sum>;
    for (const r of rows) totals[r.kind as UsageKind] = plus(totals[r.kind as UsageKind] ?? empty(), r);
    const sessions = rows.map((r) => ({
      sessionId: r.sessionId as string, kind: r.kind as UsageKind, turns: r.turns as number,
      inputTokens: r.input as number | null, outputTokens: r.output as number | null, costUsd: r.cost as number | null,
    }));
    return { totals, sessions };
  });

  app.get('/api/employees/:id/metrics', async (req) => {
    const id = must(req);
    const by = (sql: string) => Object.fromEntries((ctx.db.raw.prepare(sql).all(id) as Row[]).map((r) => [r.status, r.n as number]));
    const tasks = by('SELECT status, COUNT(*) AS n FROM tasks WHERE assignee_id = ? GROUP BY status');
    const turns = by('SELECT status, COUNT(*) AS n FROM activations WHERE employee_id = ? GROUP BY status');
    const avg = ctx.db.raw.prepare(
      `SELECT AVG((julianday(ended_at) - julianday(started_at)) * 86400000) AS ms FROM activations
       WHERE employee_id = ? AND status = 'done' AND started_at IS NOT NULL AND ended_at IS NOT NULL`,
    ).get(id) as Row;
    const finished = (turns.done ?? 0) + (turns.failed ?? 0);
    return {
      tasksCompleted: tasks.completed ?? 0,
      tasksFailed: tasks.failed ?? 0,
      activations: { done: turns.done ?? 0, failed: turns.failed ?? 0, interrupted: turns.interrupted ?? 0, cancelled: turns.cancelled ?? 0 },
      /** failed ÷ (done + failed) over activations; null until one has finished. */
      failureRate: finished ? (turns.failed ?? 0) / finished : null,
      avgTurnMs: avg.ms === null ? null : Math.round(avg.ms),
    };
  });
}
