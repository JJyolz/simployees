import { afterEach, describe, expect, it } from 'vitest';
import type { AppContext } from '../../src/context';
import { createEmployee } from '../../src/org/repo';
import { makeTestApp } from '../helpers/testApp';

/**
 * P1: GET /api/reports/morning. A read-only summary of what was actually recorded in a window: what waits for the
 * CEO, what is blocked or escalated, what finished (with its verification), who is stopped, and what was spent. Every
 * entry carries the id the UI links to. It writes nothing.
 */
let t: Awaited<ReturnType<typeof makeTestApp>> | undefined;
afterEach(async () => { await t?.close(); t = undefined; });

const rows = (ctx: AppContext) => Object.fromEntries(['events', 'tasks', 'activations', 'messages', 'approvals', 'audit_log']
  .map((tb) => [tb, (ctx.db.raw.prepare(`SELECT COUNT(*) AS n FROM ${tb}`).get() as { n: number }).n]));

describe('GET /api/reports/morning', () => {
  it('reports recorded approvals, blockers, escalations, uncertain calls, finished work, stopped people and spend', async () => {
    t = await makeTestApp();
    const since = new Date(Date.now() - 1000).toISOString();
    const ada = createEmployee(t.ctx.db, { name: 'Ada', role: 'r', provider: 'mock', autonomy: 'manual' } as never);
    const bob = createEmployee(t.ctx.db, { name: 'Bob', role: 'r', provider: 'mock', autonomy: 'manual' } as never);
    const done = t.ctx.tasks.create({ title: 'Done task', assigneeId: ada.id }, 'ceo');
    t.ctx.tasks.reportCompletion(done.id, ada.id, { summary: 'did it', evidence: [] });
    t.ctx.tasks.approve(done.id, 'ceo');
    const waiting = t.ctx.tasks.create({ title: 'Waiting task', assigneeId: ada.id }, 'ceo');
    t.ctx.tasks.reportCompletion(waiting.id, ada.id, { summary: 'please check', evidence: [] });
    const first = t.ctx.tasks.create({ title: 'First', assigneeId: bob.id }, 'ceo');
    const blocked = t.ctx.tasks.create({ title: 'Blocked task', assigneeId: bob.id, dependsOn: [first.id] }, 'ceo');
    const s = t.ctx.orchestrator.startSession(ada.id);
    const apr = t.ctx.approvals.request({ employeeId: ada.id, sessionId: s.id, tool: 'write_file', risk: 'write', summary: 'write x.md', args: {} });
    t.ctx.bus.emit({ type: 'limits.hit', employeeId: bob.id, payload: { limit: 'repeatedFailedCalls', reason: 'Stopped: Bob made the same failing call (write_file) 3 times in one turn.' } });
    t.ctx.messaging.send({ senderId: 'system', recipientId: 'ceo', type: 'system', priority: 'high', body: 'No progress on task "First" after 3 reminders to Bob.' });
    t.ctx.db.raw.prepare("INSERT INTO activations (id, employee_id, reason, input, status, created_at) VALUES ('act_x', ?, 'manual', '', 'interrupted', ?)").run(ada.id, new Date().toISOString());
    t.ctx.db.raw.prepare("INSERT INTO tool_ops (id, activation_id, attempt, employee_id, call_id, name, args, args_hash, status, started_at) VALUES ('op_u', 'act_x', 1, ?, 'c', 'send_message', '{}', 'h', 'uncertain', ?)")
      .run(ada.id, new Date().toISOString());
    t.ctx.db.raw.prepare("INSERT INTO usage (id, employee_id, kind, cost_usd, ts) VALUES ('u1', ?, 'measured', 0.25, ?)").run(ada.id, new Date().toISOString());
    t.ctx.orchestrator.startSession(bob.id);
    await t.ctx.orchestrator.stopEmployee(bob.id, 'CEO stop');

    const before = rows(t.ctx);
    const r = await t.inject('GET', `/api/reports/morning?since=${encodeURIComponent(since)}`);
    expect(r.statusCode, r.body).toBe(200);
    expect(rows(t.ctx)).toEqual(before); // read-only
    const m = r.json();
    expect(m.window.since).toBe(since);
    expect(m.approvals).toEqual([expect.objectContaining({ id: apr.id, employeeId: ada.id, employeeName: 'Ada', summary: 'write x.md' })]);
    expect(m.tasks.completed).toEqual([expect.objectContaining({ id: done.id, title: 'Done task', verification: expect.objectContaining({ status: 'unverified' }) })]);
    expect(m.tasks.awaitingApproval.map((x: { id: string }) => x.id)).toEqual([waiting.id]);
    expect(m.tasks.blocked.map((x: { id: string }) => x.id)).toEqual([blocked.id]);
    expect(m.limits).toEqual([expect.objectContaining({ limit: 'repeatedFailedCalls', employeeId: bob.id, employeeName: 'Bob', seq: expect.any(Number) })]);
    expect(m.escalations).toEqual([expect.objectContaining({ body: expect.stringMatching(/No progress/) })]);
    expect(m.uncertain).toEqual([expect.objectContaining({ opId: 'op_u', tool: 'send_message', employeeName: 'Ada' })]);
    expect(m.stopped).toEqual([{ employeeId: bob.id, employeeName: 'Bob' }]);
    expect(m.spend).toEqual({ costUsd: 0.25, turns: 1 });
  });

  it('defaults to the last 12 hours, rejects a bad since, and an empty company has an empty report', async () => {
    t = await makeTestApp();
    const m = (await t.inject('GET', '/api/reports/morning')).json();
    expect(Date.parse(m.window.until) - Date.parse(m.window.since)).toBeCloseTo(12 * 3_600_000, -4);
    expect(m).toMatchObject({ approvals: [], limits: [], escalations: [], uncertain: [], stopped: [], spend: { costUsd: 0, turns: 0 } });
    expect((await t.inject('GET', '/api/reports/morning?since=yesterday')).statusCode).toBe(400);
  });
});
