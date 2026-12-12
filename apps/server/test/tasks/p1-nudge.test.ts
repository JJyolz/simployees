import { afterEach, describe, expect, it } from 'vitest';
import type { AppContext } from '../../src/context';
import { createEmployee } from '../../src/org/repo';
import { MAX_NUDGES_WITHOUT_PROGRESS } from '../../src/tasks/service';
import { makeTestApp } from '../helpers/testApp';

/**
 * P1 / 3: POST /api/tasks/:id/nudge reminds the right person about the task, as a task turn (so it keeps the task's
 * project and worktree), deduplicated by requestId; invalid states and Stop are refused; repeated reminders without
 * progress escalate to the CEO instead of looping. A turn repeating the same failing tool call is stopped and escalated.
 */
let t: Awaited<ReturnType<typeof makeTestApp>> | undefined;
afterEach(async () => { await t?.close(); t = undefined; });

const q = (ctx: AppContext, sql: string, ...p: unknown[]) => ctx.db.raw.prepare(sql).all(...(p as never[])) as any[];
const hire = (ctx: AppContext, name: string) => createEmployee(ctx.db, { name, role: 'r', provider: 'mock', autonomy: 'manual' } as never);
const nudge = (id: string, body: object = {}) => t!.inject('POST', `/api/tasks/${id}/nudge`, body);

describe('P1-3: CEO task reminders', () => {
  it('queues one task turn for the assignee; the same requestId is deduplicated across retries', async () => {
    t = await makeTestApp();
    const a = hire(t.ctx, 'Ada');
    t.mock.script(a.id, [{ delayMs: 400 }, { text: 'working' }]);
    const task = t.ctx.tasks.create({ title: 'Ship it', assigneeId: a.id }, 'ceo');
    const r1 = await nudge(task.id, { note: 'Please finish today.', requestId: 'req-1' });
    expect(r1.statusCode, r1.body).toBe(200);
    expect(r1.json()).toMatchObject({ status: 'queued', employeeId: a.id });
    const actId = r1.json().activationId;
    const r2 = await nudge(task.id, { note: 'Please finish today.', requestId: 'req-1' });
    expect(r2.json()).toEqual({ status: 'already_queued', employeeId: a.id, activationId: actId });
    // a different request while that turn is still pending is not a second turn either
    expect((await nudge(task.id, { requestId: 'req-2' })).json()).toMatchObject({ status: 'already_queued', activationId: actId });
    const act = q(t.ctx, 'SELECT ref_type, ref_id, reason, input FROM activations WHERE id = ?', actId)[0];
    expect(act).toMatchObject({ ref_type: 'task', ref_id: task.id, reason: 'task_nudge' });
    expect(act.input).toContain('Please finish today.');
    await t.ctx.orchestrator.onIdle();
  });

  it('a task in review reminds the reviewer, not the assignee', async () => {
    t = await makeTestApp();
    const a = hire(t.ctx, 'Ada');
    const r = hire(t.ctx, 'Rex');
    const task = t.ctx.tasks.create({ title: 'Ship it', assigneeId: a.id, reviewerId: r.id }, 'ceo');
    t.ctx.tasks.reportCompletion(task.id, a.id, { summary: 'done', evidence: [] });
    expect((await nudge(task.id, { requestId: 'x' })).json()).toMatchObject({ status: 'queued', employeeId: r.id });
    await t.ctx.orchestrator.onIdle();
  });

  it('refuses clearly: no assignee, blocked, awaiting the CEO, finished, a stopped employee, an unknown task', async () => {
    t = await makeTestApp();
    const a = hire(t.ctx, 'Ada');
    const msg = async (id: string) => { const r = await nudge(id); expect(r.statusCode).toBe(409); return r.json().error.message as string; };
    expect(await msg(t.ctx.tasks.create({ title: 'Nobody' }, 'ceo').id)).toMatch(/no assignee/i);
    const first = t.ctx.tasks.create({ title: 'First', assigneeId: a.id }, 'ceo');
    expect(await msg(t.ctx.tasks.create({ title: 'Then', assigneeId: a.id, dependsOn: [first.id] }, 'ceo').id)).toMatch(/blocked/i);
    const waiting = t.ctx.tasks.create({ title: 'Wait', assigneeId: a.id }, 'ceo');
    t.ctx.tasks.reportCompletion(waiting.id, a.id, { summary: 'done', evidence: [] });
    expect(await msg(waiting.id)).toMatch(/your approval/i);
    t.ctx.tasks.approve(waiting.id, 'ceo');
    expect(await msg(waiting.id)).toMatch(/completed/i);
    await t.ctx.orchestrator.onIdle();
    t.ctx.orchestrator.startSession(a.id);
    await t.ctx.orchestrator.stopEmployee(a.id, 'CEO stop');
    expect(await msg(first.id)).toMatch(/stopped.*resume/i);
    expect((await nudge('tsk_nope')).statusCode).toBe(404);
  });

  it(`after ${MAX_NUDGES_WITHOUT_PROGRESS} reminders with no progress it escalates instead of reminding again`, async () => {
    t = await makeTestApp();
    const a = hire(t.ctx, 'Ada');
    const task = t.ctx.tasks.create({ title: 'Stuck', assigneeId: a.id }, 'ceo');
    for (let i = 0; i < MAX_NUDGES_WITHOUT_PROGRESS; i++) {
      expect((await nudge(task.id, { requestId: `r${i}` })).json().status).toBe('queued');
      await t.ctx.orchestrator.onIdle();
    }
    const stuck = await nudge(task.id, { requestId: 'r-last' });
    expect(stuck.statusCode).toBe(409);
    expect(stuck.json().error.message).toMatch(/no progress/i);
    expect(q(t.ctx, "SELECT payload FROM events WHERE type = 'limits.hit'").map((e) => JSON.parse(e.payload).limit)).toContain('nudgesWithoutProgress');
    expect(q(t.ctx, "SELECT body FROM messages WHERE recipient_id = 'ceo' AND sender_id = 'system'").some((m) => /no progress/i.test(m.body))).toBe(true);
    // progress (a status change) opens reminders again
    t.ctx.tasks.transition(task.id, 'in_progress', a.id);
    expect((await nudge(task.id, { requestId: 'after-progress' })).json().status).toBe('queued');
    await t.ctx.orchestrator.onIdle();
  });
});

describe('P1-3: a turn that repeats the same failing call is stopped and escalated', () => {
  it('the third identical failure ends the turn with a reason; nothing after it runs', async () => {
    t = await makeTestApp();
    const a = createEmployee(t.ctx.db, { name: 'Sana', role: 'r', provider: 'mock' } as never);
    const bad = { tool: 'write_file', args: { message: 'spec' } }; // what qwen2.5:7b sent in the live trial
    t.mock.script(a.id, [bad, bad, bad, { tool: 'send_message', args: { to: 'ceo', body: 'should not be sent' } }, { text: 'end' }]);
    t.ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: 'write the spec' });
    await t.ctx.orchestrator.onIdle();
    const act = q(t.ctx, 'SELECT status, error FROM activations WHERE employee_id = ?', a.id)[0];
    expect(act.status).toBe('failed');
    expect(act.error).toMatch(/same failing call.*3 times/i);
    expect(q(t.ctx, "SELECT payload FROM events WHERE type = 'limits.hit'").map((e) => JSON.parse(e.payload).limit)).toContain('repeatedFailedCalls');
    expect(q(t.ctx, "SELECT body FROM messages WHERE recipient_id = 'ceo'").map((m) => m.body).join('\n')).toMatch(/Stopped: Sana made the same failing call/);
    expect(q(t.ctx, "SELECT 1 FROM messages WHERE body = 'should not be sent'")).toEqual([]);
  });

  it('different failing calls, or the same call that then succeeds, are normal work', async () => {
    t = await makeTestApp();
    const a = createEmployee(t.ctx.db, { name: 'Ida', role: 'r', provider: 'mock' } as never);
    t.mock.script(a.id, [
      { tool: 'read_file', args: { path: 'a.md' } }, { tool: 'read_file', args: { path: 'b.md' } }, { tool: 'read_file', args: { path: 'c.md' } },
      { tool: 'read_file', args: { path: 'a.md' } }, { text: 'done' },
    ]);
    t.ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: 'look around' });
    await t.ctx.orchestrator.onIdle();
    expect(q(t.ctx, 'SELECT status FROM activations WHERE employee_id = ?', a.id)[0].status).toBe('done');
  });
});

describe('P1-3: no duplicate turns, no phantom edits', () => {
  it('an internal task reminder (e.g. a workflow resume) adds no second turn while one is pending', async () => {
    t = await makeTestApp();
    const a = hire(t.ctx, 'Ada');
    t.mock.script(a.id, [{ delayMs: 300 }, { text: 'working' }]);
    const task = t.ctx.tasks.create({ title: 'Ship it', assigneeId: a.id }, 'ceo');
    await nudge(task.id, { requestId: 'r1' });
    t.ctx.tasks.nudge(task.id, 'Workflow resumed. Continue this task.', 'wf-resume:1');
    expect(q(t.ctx, "SELECT 1 FROM activations WHERE ref_id = ?", task.id)).toHaveLength(1);
    await t.ctx.orchestrator.onIdle();
  });

  it('write_file with the content a file already has changes nothing and says so', async () => {
    t = await makeTestApp();
    const a = createEmployee(t.ctx.db, { name: 'Ada', role: 'r', provider: 'mock', permissionProfile: 'builder', autonomy: 'autonomous' } as never);
    const s = t.ctx.orchestrator.startSession(a.id);
    const call = (id: string) => t!.ctx.orchestrator.toolHost.execute(a, s, { id, name: 'write_file', args: { path: 'x.md', content: 'same' } }, new AbortController().signal);
    expect((await call('c1')).content).toMatch(/^Wrote/);
    expect((await call('c2')).content).toMatch(/^No change: x\.md already has exactly this content\./);
  });
});

describe('P0 item 6: a stalled agent repeating the same successful action back to back is stopped', () => {
  it('the same call four times in a row ends the turn with a reason; the same call with work in between does not', async () => {
    t = await makeTestApp();
    const a = createEmployee(t.ctx.db, { name: 'Sana', role: 'r', provider: 'mock' } as never);
    const same = { tool: 'read_inbox', args: {} };
    t.mock.script(a.id, [same, same, same, same, { tool: 'send_message', args: { to: 'ceo', body: 'never sent' } }, { text: 'end' }]);
    t.ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: 'go' });
    await t.ctx.orchestrator.onIdle();
    const act = q(t.ctx, 'SELECT status, error FROM activations WHERE employee_id = ?', a.id)[0];
    expect(act.status).toBe('failed');
    expect(act.error).toMatch(/same action \(read_inbox\) 4 times in a row/);
    expect(q(t.ctx, "SELECT 1 FROM messages WHERE body = 'never sent'")).toEqual([]);

    const b = createEmployee(t.ctx.db, { name: 'Ivan', role: 'r', provider: 'mock' } as never);
    const read = { tool: 'read_inbox', args: {} };
    const other = { tool: 'query_knowledge', args: { query: 'x' } };
    t.mock.script(b.id, [read, other, read, other, read, other, read, { text: 'done' }]);
    t.ctx.orchestrator.enqueue({ employeeId: b.id, reason: 'manual', input: 'go' });
    await t.ctx.orchestrator.onIdle();
    expect(q(t.ctx, 'SELECT status FROM activations WHERE employee_id = ?', b.id)[0].status).toBe('done');
  });
});
