import { afterEach, describe, expect, it } from 'vitest';
import { createEmployee } from '../../src/org/repo';
import { reconcileOnBoot } from '../../src/orchestrator/reconcile';
import { sweepStaleSessions } from '../../src/orchestrator/watchdog';
import { makeTestApp } from '../helpers/testApp';
import { waitFor } from '../helpers/waitFor';

let t: Awaited<ReturnType<typeof makeTestApp>>;
afterEach(async () => { await t?.close(); t = undefined as any; });

const iso = (msAgo = 0) => new Date(Date.now() - msAgo).toISOString();

function seed(status: string, heartbeatAgoMs: number) {
  const db = t.ctx.db.raw;
  const e = createEmployee(t.ctx.db, { name: 'Ada', role: 'Engineer', provider: 'mock' });
  const sid = `ses_${crypto.randomUUID()}`;
  db.prepare("INSERT INTO sessions (id, employee_id, provider, status, activity, started_at, heartbeat_at) VALUES (?, ?, 'mock', ?, 'coding', ?, ?)")
    .run(sid, e.id, status, iso(120_000), iso(heartbeatAgoMs));
  return { e, sid };
}

describe('boot reconciliation', () => {
  it('running session → disconnected, running activation → interrupted, pending approval → expired; nothing re-queued', async () => {
    t = await makeTestApp();
    const db = t.ctx.db.raw;
    const { e, sid } = seed('running', 1000);
    db.prepare("INSERT INTO activations (id, employee_id, session_id, reason, input, status, attempts, created_at, started_at) VALUES ('act_run', ?, ?, 'manual', 'x', 'running', 1, ?, ?)")
      .run(e.id, sid, iso(), iso());
    db.prepare("INSERT INTO activations (id, employee_id, reason, input, status, created_at) VALUES ('act_q', ?, 'manual', 'y', 'queued', ?)")
      .run(e.id, iso());
    db.prepare("INSERT INTO approvals (id, employee_id, session_id, kind, summary, status, created_at) VALUES ('apr_1', ?, ?, 'exec', 'run npm', 'pending', ?)")
      .run(e.id, sid, iso());

    const res = reconcileOnBoot(t.ctx);
    expect(res).toEqual({ disconnected: 1, interrupted: 2, expired: 1, meetingsPaused: 0, workflowsPaused: 0, continued: 0 });
    expect(db.prepare('SELECT status, activity FROM sessions WHERE id = ?').get(sid)).toEqual({ status: 'disconnected', activity: 'offline' });
    expect((db.prepare("SELECT status FROM activations WHERE id = 'act_run'").get() as any).status).toBe('interrupted');
    expect((db.prepare("SELECT status FROM activations WHERE id = 'act_q'").get() as any).status).toBe('interrupted');
    expect((db.prepare("SELECT status FROM approvals WHERE id = 'apr_1'").get() as any).status).toBe('expired');
    expect(db.prepare("SELECT COUNT(*) n FROM sessions WHERE status = 'running'").get()).toEqual({ n: 0 });

    // nothing is re-run afterwards
    await t.ctx.orchestrator.onIdle();
    expect(t.ctx.bus.since(0).filter((x) => x.type === 'turn.started')).toHaveLength(0);
    expect(db.prepare("SELECT COUNT(*) n FROM activations WHERE status IN ('queued','running')").get()).toEqual({ n: 0 });
    expect(t.ctx.bus.since(0).some((x) => x.type === 'session.status' && x.payload.status === 'disconnected')).toBe(true);
    // second run is a no-op
    expect(reconcileOnBoot(t.ctx)).toEqual({ disconnected: 0, interrupted: 0, expired: 0, meetingsPaused: 0, workflowsPaused: 0, continued: 0 });
  });
});

describe('watchdog', () => {
  it('marks a running session with a stale heartbeat disconnected', async () => {
    t = await makeTestApp();
    const stale = seed('running', 61_000);
    const fresh = seed('running', 1_000);
    expect(sweepStaleSessions(t.ctx, 60_000)).toBe(1);
    const db = t.ctx.db.raw;
    expect(db.prepare('SELECT status, activity FROM sessions WHERE id = ?').get(stale.sid)).toEqual({ status: 'disconnected', activity: 'offline' });
    expect((db.prepare('SELECT status FROM sessions WHERE id = ?').get(fresh.sid) as any).status).toBe('running');
    const ev = t.ctx.bus.since(0).filter((x) => x.sessionId === stale.sid).map((x) => [x.type, x.payload.status ?? x.payload.activity]);
    expect(ev).toEqual([['session.status', 'disconnected'], ['activity.changed', 'offline']]);
  });

  it('running turns write heartbeat_at', async () => {
    t = await makeTestApp({ orchestrator: { heartbeatMs: 10 } });
    const e = createEmployee(t.ctx.db, { name: 'Ada', role: 'Engineer', provider: 'mock' });
    t.mock.script(e.id, [{ delayMs: 5000 }]);
    t.ctx.orchestrator.enqueue({ employeeId: e.id, reason: 'manual', input: 'x' });
    const beat = () => (t.ctx.db.raw.prepare('SELECT heartbeat_at FROM sessions').get() as any).heartbeat_at as string;
    const first = beat();
    expect(first).toBeTruthy();
    await waitFor(() => beat() !== first);
    expect(beat() > first).toBe(true);
    await t.ctx.orchestrator.stopEmployee(e.id, 'done');
  });
});
