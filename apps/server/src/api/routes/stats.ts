import { workState } from '../../orchestrator/state';
import { listEmployees } from '../../org/repo';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../../context';

type Row = Record<string, any>;
const HOUR = 3_600_000;
const WINDOWS = { '24h': 24 * HOUR, '7d': 7 * 24 * HOUR, '30d': 30 * 24 * HOUR } as const;
const Query = z.object({ since: z.enum(['24h', '7d', '30d']).default('24h') }).strict();

/** Task states that mean work is under way (a project with one of these is "running"). */
const IN_FLIGHT = "('assigned','in_progress','waiting','blocked','in_review','awaiting_approval')";
const BLOCKED_ACTIVITY = new Set(['blocked', 'rate_limited', 'provider_unreachable', 'awaiting_approval']);
/** Turn-duration bins in ms: [upper bound, label]. */
const BINS: [number, string][] = [[5_000, '< 5 s'], [15_000, '5–15 s'], [30_000, '15–30 s'], [60_000, '30–60 s'], [120_000, '1–2 min'], [300_000, '2–5 min'], [Infinity, '> 5 min']];

const iso = (ms: number) => new Date(ms).toISOString();

/** Read-only dashboard numbers. Usage kinds are reported side by side and never added together. */
export function statsRoutes(app: FastifyInstance, ctx: AppContext): void {
  const all = <T = Row>(sql: string, ...args: (string | number)[]) => ctx.db.raw.prepare(sql).all(...args) as T[];
  const one = (sql: string, ...args: (string | number)[]) => ctx.db.raw.prepare(sql).get(...args) as Row;

  app.get('/api/stats', async (req) => {
    const { since } = Query.parse(req.query);
    const from = iso(Date.now() - WINDOWS[since]);
    const day = iso(Date.now() - WINDOWS['24h']);

    // each non-archived employee is classified by their latest session
    const employees = { total: 0, active: 0, idle: 0, blocked: 0, offline: 0, queued: 0 };
    // work waiting for a free slot (the concurrency cap): such an employee is queued, not idle or offline
    const waiting = new Set(all("SELECT DISTINCT employee_id AS id FROM activations WHERE status = 'queued'").map((r) => r.id as string));
    const latest = new Map(all(
      `SELECT s.employee_id AS id, s.status, s.activity FROM sessions s
       WHERE s.started_at = (SELECT MAX(started_at) FROM sessions WHERE employee_id = s.employee_id)`,
    ).map((r) => [r.id as string, r]));
    for (const e of all("SELECT id, status FROM employees WHERE status != 'archived'")) {
      const s = latest.get(e.id);
      const state = e.status === 'paused' || !s || s.status === 'stopped' || s.status === 'disconnected' ? 'offline'
        : s.status === 'failed' || s.status === 'waiting_approval' || BLOCKED_ACTIVITY.has(s.activity) ? 'blocked'
          : s.status === 'running' ? 'active' : 'idle';
      employees.total++;
      // work held for a paused or CEO-stopped employee does not make them "queued": it waits for the CEO, not a slot
      const held = e.status === 'paused' || s?.status === 'stopped';
      employees[(state === 'idle' || state === 'offline') && waiting.has(e.id) && !held ? 'queued' : state]++;
    }

    // P0 item 2: the same states every other view shows
    const workStates: Record<string, number> = {};
    for (const e of listEmployees(ctx.db)) if (e.status !== 'archived') { const w = workState(ctx, e).state; workStates[w] = (workStates[w] ?? 0) + 1; }

    const kinds = Object.fromEntries(all(
      'SELECT kind, COUNT(*) AS turns, SUM(input_tokens) AS i, SUM(output_tokens) AS o, SUM(cost_usd) AS cost FROM usage WHERE ts >= ? GROUP BY kind', from,
    ).map((r) => [r.kind, r]));
    const tokens = (r?: Row) => (r ? (r.i ?? 0) + (r.o ?? 0) : 0);
    const taskCount = (status: string) => one('SELECT COUNT(*) AS n FROM tasks WHERE status = ? AND updated_at >= ?', status, from).n as number;

    const latestSeq = ctx.bus.latestSeq();
    return {
      workStates,
      since,
      employees,
      projects: { running: one(`SELECT COUNT(DISTINCT p.id) AS n FROM projects p JOIN tasks t ON t.project_id = p.id WHERE p.status = 'active' AND t.status IN ${IN_FLIGHT}`).n },
      meetings: { active: one("SELECT COUNT(*) AS n FROM meetings WHERE status IN ('running','paused','summarizing')").n },
      approvals: {
        pending: one("SELECT COUNT(*) AS n FROM approvals WHERE status = 'pending'").n,
        tasksAwaiting: one("SELECT COUNT(*) AS n FROM tasks WHERE status = 'awaiting_approval'").n,
      },
      tasks: { completed: taskCount('completed'), failed: taskCount('failed') },
      failures24h: one("SELECT COUNT(*) AS n FROM activations WHERE status = 'failed' AND ended_at >= ?", day).n,
      recentFailures: all(
        `SELECT a.id AS activationId, a.employee_id AS employeeId, e.name AS employeeName, a.error, a.ended_at AS endedAt
         FROM activations a LEFT JOIN employees e ON e.id = a.employee_id
         WHERE a.status = 'failed' AND a.ended_at >= ? ORDER BY a.ended_at DESC LIMIT 10`, from,
      ),
      usage: {
        measured: { tokens: tokens(kinds.measured), costUsd: kinds.measured?.cost ?? null, turns: kinds.measured?.turns ?? 0 },
        estimated: { tokens: tokens(kinds.estimated), turns: kinds.estimated?.turns ?? 0 },
        unavailableCount: kinds.unavailable?.turns ?? 0,
      },
      recent: ctx.bus.since(Math.max(0, latestSeq - 20), 20),
    };
  });

  app.get('/api/analytics', async (req) => {
    const { since } = Query.parse(req.query);
    const hourly = since === '24h';
    const step = hourly ? HOUR : 24 * HOUR;
    const n = WINDOWS[since] / step;
    const key = (ms: number) => iso(ms).slice(0, hourly ? 13 : 10);
    const end = Math.floor(Date.now() / step) * step; // start of the current hour or UTC day
    const buckets = Array.from({ length: n }, (_, i) => end - (n - 1 - i) * step);
    const firstBucket = iso(buckets[0]!);
    const from = iso(Date.now() - WINDOWS[since]);

    const counts = new Map<string, number>();
    for (const r of all("SELECT updated_at AS ts FROM tasks WHERE status = 'completed' AND updated_at >= ?", firstBucket)) {
      const k = (r.ts as string).slice(0, hourly ? 13 : 10);
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }

    const by = new Map<string, Row>();
    for (const r of all(
      `SELECT u.employee_id AS employeeId, e.name, u.kind, COUNT(*) AS turns, SUM(u.input_tokens) AS i, SUM(u.output_tokens) AS o
       FROM usage u LEFT JOIN employees e ON e.id = u.employee_id WHERE u.ts >= ? GROUP BY u.employee_id, u.kind`, from,
    )) {
      const row = by.get(r.employeeId) ?? {
        employeeId: r.employeeId, name: r.name ?? 'Unknown', measured: { tokens: 0, turns: 0 }, estimated: { tokens: 0, turns: 0 }, unavailableTurns: 0,
      };
      if (r.kind === 'unavailable') row.unavailableTurns += r.turns;
      else row[r.kind] = { tokens: (r.i ?? 0) + (r.o ?? 0), turns: r.turns };
      by.set(r.employeeId, row);
    }

    const bins = BINS.map(([, label]) => ({ label, count: 0 }));
    let turns = 0;
    for (const r of all(
      `SELECT (julianday(ended_at) - julianday(started_at)) * 86400000 AS ms FROM activations
       WHERE status = 'done' AND started_at IS NOT NULL AND ended_at IS NOT NULL AND ended_at >= ?`, from,
    )) {
      bins[BINS.findIndex(([max]) => r.ms < max)]!.count++;
      turns++;
    }

    const grouped = (table: string, col: string) => Object.fromEntries(all(`SELECT status, COUNT(*) AS n FROM ${table} WHERE ${col} >= ? GROUP BY status`, from).map((r) => [r.status, r.n as number]));
    const m = grouped('meetings', 'created_at');
    const w = grouped('workflow_runs', 'started_at');
    const sum = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0);
    return {
      since,
      bucket: hourly ? 'hour' : 'day',
      tasksOverTime: buckets.map((b) => ({ start: iso(b), completed: counts.get(key(b)) ?? 0 })),
      usageByEmployee: [...by.values()].sort((a, b) => b.measured.tokens - a.measured.tokens || b.estimated.tokens - a.estimated.tokens),
      turnDurations: { n: turns, buckets: bins },
      meetings: { total: sum(m), ended: m.ended ?? 0, failed: m.failed ?? 0, active: (m.running ?? 0) + (m.paused ?? 0) + (m.summarizing ?? 0) },
      workflows: { total: sum(w), completed: w.completed ?? 0, failed: w.failed ?? 0, running: (w.running ?? 0) + (w.paused ?? 0) },
    };
  });
}
