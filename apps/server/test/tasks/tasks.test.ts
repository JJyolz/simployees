import { afterEach, describe, expect, it } from 'vitest';
import { createDepartment } from '../../src/org/repo';
import { toolKit } from '../tools/setup';
import { makeTestApp } from '../helpers/testApp';

let t: Awaited<ReturnType<typeof makeTestApp>>;
afterEach(async () => { await t?.close(); t = undefined as any; });

const setup = async (settings = {}) => {
  t = await makeTestApp({ settings });
  return toolKit(t);
};
const acts = (taskId: string) =>
  t.ctx.db.raw.prepare('SELECT * FROM activations WHERE ref_id = ? ORDER BY rowid').all(taskId) as Record<string, any>[];
const row = (id: string) => t.ctx.db.raw.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as Record<string, any>;
const mk = (input: object = {}) => t.ctx.tasks.create({ title: 'Build login', ...input }, 'ceo');
const failsWith = (fn: () => unknown, code = 'forbidden') => expect(fn).toThrow(expect.objectContaining({ code }));

describe('task state machine', () => {
  it('report_completion never completes: it goes to in_review or awaiting_approval', async () => {
    const k = await setup();
    const a = k.hire('Ada', { autonomy: 'manual' });
    const r = k.hire('Rev', { autonomy: 'manual' });
    const noRev = await mk({ assigneeId: a.id });
    await t.ctx.tasks.transition(noRev.id, 'in_progress', a.id);
    const o = await k.call(a, 'report_completion', { taskId: noRev.id, summary: 'did it' });
    expect(o.ok).toBe(true);
    expect(row(noRev.id).status).toBe('awaiting_approval');
    const withRev = await mk({ assigneeId: a.id, reviewerId: r.id, requiresApproval: false });
    await t.ctx.tasks.transition(withRev.id, 'in_progress', a.id);
    await t.ctx.tasks.reportCompletion(withRev.id, a.id, { summary: 'done', evidence: [{ kind: 'test_result', summary: '12 pass' }] });
    expect(row(withRev.id).status).toBe('in_review');
    expect((t.ctx.db.raw.prepare('SELECT * FROM task_evidence WHERE task_id = ?').all(withRev.id) as any[]).map((e) => e.kind).sort())
      .toEqual(['note', 'test_result']);
  });

  it('report_completion needs a summary or evidence', async () => {
    const k = await setup();
    const a = k.hire('Ada', { autonomy: 'manual' });
    const task = await mk({ assigneeId: a.id });
    await t.ctx.tasks.transition(task.id, 'in_progress', a.id);
    expect(() => t.ctx.tasks.reportCompletion(task.id, a.id, { summary: '  ', evidence: [] })).toThrow(/evidence|summary/);
    expect(row(task.id).status).toBe('in_progress');
  });

  it('CEO approve completes; illegal backlog->completed throws; only the CEO cancels', async () => {
    const k = await setup();
    const a = k.hire('Ada', { autonomy: 'manual' });
    const task = await mk({ assigneeId: a.id });
    expect(() => t.ctx.tasks.transition(task.id, 'completed', 'ceo')).toThrow(/Cannot move/);
    expect(() => t.ctx.tasks.transition(task.id, 'cancelled', a.id)).toThrow(expect.objectContaining({ code: 'forbidden' }));
    await t.ctx.tasks.transition(task.id, 'in_progress', a.id);
    await t.ctx.tasks.reportCompletion(task.id, a.id, { summary: 'ok', evidence: [] });
    expect(() => t.ctx.tasks.transition(task.id, 'completed', a.id)).toThrow(expect.objectContaining({ code: 'forbidden' }));
    const res = await t.inject('POST', `/api/tasks/${task.id}/approve`, { note: 'good' });
    expect(res.statusCode).toBe(200);
    expect(row(task.id).status).toBe('completed');
    expect(k.auditRows('task.approve')).toHaveLength(1);
    const hist = t.ctx.db.raw.prepare('SELECT to_status FROM task_history WHERE task_id = ? ORDER BY id').all(task.id) as any[];
    expect(hist.map((h) => h.to_status)).toEqual(['backlog', 'assigned', 'in_progress', 'awaiting_approval', 'completed']);
    expect(k.events('task.updated').length).toBeGreaterThan(0);
    expect(k.events('task.created')).toHaveLength(1);
  });

  it('agent B cannot transition agent A\'s task', async () => {
    const k = await setup();
    const a = k.hire('Ada', { autonomy: 'manual' });
    const b = k.hire('Bob', { autonomy: 'manual' });
    const task = await mk({ assigneeId: a.id });
    expect(() => t.ctx.tasks.transition(task.id, 'in_progress', b.id)).toThrow(expect.objectContaining({ code: 'forbidden' }));
    await t.ctx.tasks.transition(task.id, 'in_progress', a.id);
    expect(() => t.ctx.tasks.reportCompletion(task.id, b.id, { summary: 'x', evidence: [] })).toThrow(expect.objectContaining({ code: 'forbidden' }));
    expect((await k.call(b, 'report_completion', { taskId: task.id, summary: 'x' })).ok).toBe(false);
    expect(row(task.id).status).toBe('in_progress');
  });

  it('claim takes an unassigned task; a taken task cannot be claimed', async () => {
    const k = await setup();
    const a = k.hire('Ada', { autonomy: 'manual' });
    const b = k.hire('Bob', { autonomy: 'manual' });
    const task = await mk();
    expect((await k.call(a, 'claim_task', { taskId: task.id })).ok).toBe(true);
    expect(row(task.id)).toMatchObject({ status: 'in_progress', assignee_id: a.id });
    expect((await k.call(b, 'claim_task', { taskId: task.id })).ok).toBe(false);
  });

  it('reviewer approve -> completed (or awaiting_approval when required); changes -> in_progress + re-activation', async () => {
    const k = await setup();
    const a = k.hire('Ada', { autonomy: 'autonomous' });
    const r = k.hire('Rev', { autonomy: 'manual' });
    const x = k.hire('Xan', { autonomy: 'manual' });
    const task = await mk({ assigneeId: a.id, reviewerId: r.id, requiresApproval: false });
    await t.ctx.tasks.transition(task.id, 'in_progress', a.id);
    await t.ctx.tasks.reportCompletion(task.id, a.id, { summary: 'done', evidence: [] });
    expect(() => t.ctx.tasks.review(task.id, x.id, 'approve')).toThrow(expect.objectContaining({ code: 'forbidden' }));
    await t.ctx.tasks.review(task.id, r.id, 'changes', 'add tests');
    expect(row(task.id).status).toBe('in_progress');
    expect(acts(task.id).some((x) => x.input.includes('add tests'))).toBe(true);
    await t.ctx.tasks.reportCompletion(task.id, a.id, { summary: 'done again', evidence: [] });
    expect((await k.call(r, 'review_task', { taskId: task.id, verdict: 'approve', note: 'lgtm' })).ok).toBe(true);
    expect(row(task.id).status).toBe('completed');
    const req = await mk({ assigneeId: a.id, reviewerId: r.id });
    await t.ctx.tasks.transition(req.id, 'in_progress', a.id);
    await t.ctx.tasks.reportCompletion(req.id, a.id, { summary: 'done', evidence: [] });
    await t.ctx.tasks.review(req.id, r.id, 'approve');
    expect(row(req.id).status).toBe('awaiting_approval');
  });

  it('moving to in_review activates the reviewer with the evidence summary', async () => {
    const k = await setup();
    const a = k.hire('Ada', { autonomy: 'manual' });
    const r = k.hire('Rev', { autonomy: 'autonomous' });
    const task = await mk({ assigneeId: a.id, reviewerId: r.id });
    await t.ctx.tasks.transition(task.id, 'in_progress', a.id);
    await t.ctx.tasks.reportCompletion(task.id, a.id, { summary: 'all done', evidence: [{ kind: 'test_result', summary: '9 tests pass' }] });
    const act = acts(task.id).find((x) => x.employee_id === r.id)!;
    expect(act.input).toMatch(/review_task/);
    expect(act.input).toContain(`taskId "${task.id}"`);
    expect(act.input).not.toContain('task_id');
    expect(act.input).toMatch(/9 tests pass/);
    expect(act.input).toMatch(/Build login/);
  });

  it('CEO reject sends the task back to in_progress with a re-activation', async () => {
    const k = await setup();
    const a = k.hire('Ada', { autonomy: 'autonomous' });
    const task = await mk({ assigneeId: a.id });
    await t.ctx.tasks.transition(task.id, 'in_progress', a.id);
    await t.ctx.tasks.reportCompletion(task.id, a.id, { summary: 'x', evidence: [] });
    const res = await t.inject('POST', `/api/tasks/${task.id}/reject`, { note: 'missing edge case' });
    expect(res.statusCode).toBe(200);
    expect(row(task.id).status).toBe('in_progress');
    expect(acts(task.id).some((x) => x.input.includes('missing edge case'))).toBe(true);
    expect(k.auditRows('task.reject')).toHaveLength(1);
  });
});

describe('assignment, delegation, limits, dependencies', () => {
  it('assigning enqueues exactly one activation with the task text and acceptance criteria', async () => {
    const k = await setup();
    const a = k.hire('Ada', { autonomy: 'autonomous' });
    const task = await mk({ description: 'Email + password', acceptanceCriteria: ['rejects bad password', 'has tests'] });
    const res = await t.inject('POST', `/api/tasks/${task.id}/assign`, { employeeId: a.id });
    expect(res.statusCode).toBe(200);
    const list = acts(task.id);
    expect(list).toHaveLength(1);
    expect(list[0]!.dedupe_key).toBe(`task:${task.id}:assign:1`);
    for (const s of ['Build login', 'Email + password', 'rejects bad password', 'has tests', 'report_completion']) expect(list[0]!.input).toContain(s);
    expect(row(task.id).status).toBe('assigned');
  });

  it('a manual employee is assigned without an activation', async () => {
    const k = await setup();
    const a = k.hire('Ada', { autonomy: 'manual' });
    const task = await mk();
    await t.inject('POST', `/api/tasks/${task.id}/assign`, { employeeId: a.id });
    expect(acts(task.id)).toHaveLength(0);
    expect(row(task.id).assignee_id).toBe(a.id);
  });

  it('maxOpenTasks hit -> 409 limit', async () => {
    const k = await setup();
    const a = k.hire('Ada', { autonomy: 'manual', maxOpenTasks: 1 });
    const t1 = await mk(); const t2 = await mk({ title: 'Second' });
    expect((await t.inject('POST', `/api/tasks/${t1.id}/assign`, { employeeId: a.id })).statusCode).toBe(200);
    const res = await t.inject('POST', `/api/tasks/${t2.id}/assign`, { employeeId: a.id });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('limit');
  });

  it('delegate: direct reports and department peers only; outsiders forbidden', async () => {
    const k = await setup();
    const eng = createDepartment(t.ctx.db, { name: 'Engineering' });
    const ops = createDepartment(t.ctx.db, { name: 'Ops' });
    const mgr = k.hire('Mia', { departmentId: eng.id, autonomy: 'manual' });
    const report = k.hire('Rex', { departmentId: ops.id, managerId: mgr.id, autonomy: 'manual' });
    const outsider = k.hire('Oz', { departmentId: ops.id, autonomy: 'manual' });
    const task = await mk({ assigneeId: mgr.id });
    const bad = await k.call(mgr, 'delegate_task', { taskId: task.id, to: outsider.id });
    expect(bad.ok).toBe(false);
    expect(bad.content).toMatch(/direct reports|department/);
    expect(() => t.ctx.tasks.delegate(task.id, outsider.id, mgr.id)).toThrow(expect.objectContaining({ code: 'forbidden' }));
    expect((await k.call(mgr, 'delegate_task', { taskId: task.id, to: report.id })).ok).toBe(true);
    expect(row(task.id)).toMatchObject({ assignee_id: report.id, status: 'assigned' });
    // the delegate no longer owns it
    expect((await k.call(mgr, 'delegate_task', { taskId: task.id, to: report.id })).ok).toBe(false);
  });

  it('unfinished dependency -> blocked with a note; completing the dependency unblocks', async () => {
    const k = await setup();
    const a = k.hire('Ada', { autonomy: 'manual' });
    const dep = await mk({ title: 'Schema' });
    const task = await mk({ assigneeId: a.id, dependsOn: [dep.id] });
    expect(row(task.id).status).toBe('blocked');
    const h = t.ctx.db.raw.prepare('SELECT note FROM task_history WHERE task_id = ? ORDER BY id DESC').get(task.id) as any;
    expect(h.note).toMatch(/dependenc/i);
    expect(() => t.ctx.tasks.transition(task.id, 'in_progress', a.id)).toThrow(/dependenc/i);
    await t.ctx.tasks.assign(dep.id, a.id, 'ceo');
    await t.ctx.tasks.transition(dep.id, 'in_progress', a.id);
    await t.ctx.tasks.reportCompletion(dep.id, a.id, { summary: 'ok', evidence: [] });
    await t.ctx.tasks.approve(dep.id, 'ceo');
    expect(row(task.id).status).toBe('assigned');
  });
});

describe('projects and REST', () => {
  it('creates, lists, patches projects; creates and filters tasks; GET task has evidence, history, deps', async () => {
    const k = await setup();
    const a = k.hire('Ada', { autonomy: 'manual' });
    const p = await t.inject('POST', '/api/projects', { name: 'Site', objective: 'Ship', kind: 'code', members: [{ employeeId: a.id, role: 'lead' }] });
    expect(p.statusCode).toBe(201);
    const pid = p.json().id;
    expect(pid).toMatch(/^prj_/);
    expect((await t.inject('GET', '/api/projects')).json()).toHaveLength(1);
    expect((await t.inject('POST', '/api/projects', { name: '' })).statusCode).toBe(400);
    const tk = await t.inject('POST', '/api/tasks', { title: 'T1', projectId: pid, assigneeId: a.id, acceptanceCriteria: ['c1'] });
    expect(tk.statusCode).toBe(201);
    expect((await t.inject('PATCH', `/api/projects/${pid}`, { status: 'archived' })).json().archivedAt).toBeTruthy();
    await t.inject('POST', '/api/tasks', { title: 'T2' });
    expect((await t.inject('GET', `/api/tasks?project=${pid}`)).json()).toHaveLength(1);
    expect((await t.inject('GET', `/api/tasks?assignee=${a.id}&status=assigned`)).json()).toHaveLength(1);
    expect((await t.inject('GET', '/api/tasks')).json()).toHaveLength(2);
    const upd = await t.inject('PATCH', `/api/tasks/${tk.json().id}`, { title: 'T1b', priority: 'high' });
    expect(upd.json()).toMatchObject({ title: 'T1b', priority: 'high' });
    const full = (await t.inject('GET', `/api/tasks/${tk.json().id}`)).json();
    expect(full.task.acceptanceCriteria).toEqual(['c1']);
    expect(full.history.length).toBeGreaterThan(0);
    expect(full).toHaveProperty('evidence');
    expect(full).toHaveProperty('dependsOn');
    expect((await t.inject('GET', '/api/tasks/tsk_nope')).statusCode).toBe(404);
    expect((await t.inject('POST', `/api/tasks/${tk.json().id}/cancel`, {})).statusCode).toBe(200);
    expect(row(tk.json().id).status).toBe('cancelled');
  });
});

describe('independent review', () => {
  it('the reviewer can never be the assignee, by any path', async () => {
    const k = await setup();
    const r = k.hire('Rev', { autonomy: 'manual' });
    const a = k.hire('Ada', { autonomy: 'manual', managerId: r.id });
    // create with reviewer === assignee
    failsWith(() => mk({ assigneeId: r.id, reviewerId: r.id }));
    // reviewer claims
    const open = mk({ reviewerId: r.id, requiresApproval: false });
    expect((await k.call(r, 'claim_task', { taskId: open.id })).ok).toBe(false);
    failsWith(() => t.ctx.tasks.assign(open.id, r.id, 'ceo'));
    // assignee delegates to the reviewer
    const task = mk({ assigneeId: a.id, reviewerId: r.id });
    expect((await k.call(a, 'delegate_task', { taskId: task.id, to: r.id })).ok).toBe(false);
    // PATCH reviewer to the assignee
    const res = await t.inject('PATCH', `/api/tasks/${task.id}`, { reviewerId: a.id });
    expect(res.statusCode).toBe(403);
    // review() refuses reviewer === assignee even if the data got there
    t.ctx.db.raw.prepare('UPDATE tasks SET assignee_id = reviewer_id, status = ? WHERE id = ?').run('in_review', task.id);
    failsWith(() => t.ctx.tasks.review(task.id, r.id, 'approve'));
    expect(row(task.id).status).toBe('in_review');
  });

  it('only the CEO changes reviewer and requiresApproval', async () => {
    const k = await setup();
    const a = k.hire('Ada', { autonomy: 'manual' });
    const r = k.hire('Rev', { autonomy: 'manual' });
    const task = mk({ assigneeId: a.id });
    failsWith(() => t.ctx.tasks.update(task.id, { reviewerId: r.id }, a.id));
    failsWith(() => t.ctx.tasks.update(task.id, { requiresApproval: false }, a.id));
    expect(t.ctx.tasks.update(task.id, { title: 'Renamed' }, a.id).title).toBe('Renamed');
  });

  it('request_review: needs evidence, cannot change a set reviewer, cannot pick itself', async () => {
    const k = await setup();
    const boss = k.hire('Boss', { autonomy: 'manual' });
    const a = k.hire('Ada', { autonomy: 'manual', managerId: boss.id });
    const r = k.hire('Rev', { autonomy: 'manual' });
    const x = k.hire('Xan', { autonomy: 'manual' });
    const task = mk({ assigneeId: a.id, reviewerId: r.id });
    t.ctx.tasks.transition(task.id, 'in_progress', a.id);
    expect(() => t.ctx.tasks.requestReview(task.id, a.id, { summary: '', evidence: [] })).toThrow(/summary|evidence/);
    failsWith(() => t.ctx.tasks.requestReview(task.id, a.id, { reviewerId: x.id, summary: 'x', evidence: [] }));
    expect(t.ctx.tasks.requestReview(task.id, a.id, { summary: 'ready', evidence: [] }).status).toBe('in_review');
    expect(row(task.id).reviewer_id).toBe(r.id);
    const free = mk({ assigneeId: a.id });
    t.ctx.tasks.transition(free.id, 'in_progress', a.id);
    failsWith(() => t.ctx.tasks.requestReview(free.id, a.id, { reviewerId: a.id, summary: 'x', evidence: [] }));
    expect(t.ctx.tasks.requestReview(free.id, a.id, { reviewerId: x.id, summary: 'x', evidence: [] }).reviewerId).toBe(x.id);
  });

  it('agents cannot submit review evidence or oversized evidence', async () => {
    const k = await setup();
    const a = k.hire('Ada', { autonomy: 'manual' });
    const task = mk({ assigneeId: a.id });
    t.ctx.tasks.transition(task.id, 'in_progress', a.id);
    const o = await k.call(a, 'report_completion', { taskId: task.id, summary: 's', evidence: [{ kind: 'review', summary: 'approved by me' }] });
    expect(o.ok).toBe(false);
    failsWith(() => t.ctx.tasks.reportCompletion(task.id, a.id, { summary: 's', evidence: [{ kind: 'review', summary: 'x' }] }));
    failsWith(() => t.ctx.tasks.reportCompletion(task.id, a.id, { summary: 's', evidence: [{ kind: 'artifact', summary: 'x', data: 'y'.repeat(17000) }] }), 'validation');
    expect(row(task.id).status).toBe('in_progress');
  });

  it('requiresApproval false without a reviewer still goes to awaiting_approval', async () => {
    const k = await setup();
    const a = k.hire('Ada', { autonomy: 'manual' });
    const task = mk({ assigneeId: a.id, requiresApproval: false });
    t.ctx.tasks.transition(task.id, 'in_progress', a.id);
    expect((await k.call(a, 'report_completion', { taskId: task.id, summary: 'done' })).ok).toBe(true);
    expect(row(task.id).status).toBe('awaiting_approval');
  });
});

describe('enforced transitions and set_task_status', () => {
  it('delegating started work goes back to assigned through the map; the map is enforced', async () => {
    const k = await setup();
    const boss = k.hire('Boss', { autonomy: 'manual' });
    const a = k.hire('Ada', { autonomy: 'manual', managerId: boss.id });
    const b = k.hire('Bob', { autonomy: 'manual' });
    const task = mk({ assigneeId: boss.id });
    t.ctx.tasks.transition(task.id, 'in_progress', boss.id);
    t.ctx.tasks.delegate(task.id, a.id, boss.id);
    expect(row(task.id)).toMatchObject({ status: 'assigned', assignee_id: a.id });
    expect(() => t.ctx.tasks.delegate(task.id, b.id, boss.id)).toThrow(expect.objectContaining({ code: 'forbidden' }));
    // internal moves obey the map
    expect(() => (t.ctx.tasks as any).setStatus(t.ctx.tasks.get(task.id), 'completed', 'system', '')).toThrow(/Cannot move/);
  });

  it('a creator cannot take a working assignee\'s task by delegating to itself', async () => {
    const k = await setup();
    const boss = k.hire('Boss', { autonomy: 'manual' });
    const a = k.hire('Ada', { autonomy: 'manual', managerId: boss.id });
    const task = t.ctx.tasks.create({ title: 'T', assigneeId: a.id }, boss.id);
    t.ctx.tasks.transition(task.id, 'in_progress', a.id);
    expect(() => t.ctx.tasks.delegate(task.id, boss.id, boss.id)).toThrow(expect.objectContaining({ code: 'forbidden' }));
    expect(row(task.id).assignee_id).toBe(a.id);
  });

  it('set_task_status: own tasks, note required, blocked flags the activity, no escape from review', async () => {
    const k = await setup();
    const a = k.hire('Ada', { autonomy: 'manual' });
    const b = k.hire('Bob', { autonomy: 'manual' });
    const task = mk({ assigneeId: a.id });
    expect((await k.call(a, 'set_task_status', { taskId: task.id, status: 'in_progress' })).ok).toBe(true);
    expect((await k.call(b, 'set_task_status', { taskId: task.id, status: 'waiting', note: 'x' })).ok).toBe(false);
    expect((await k.call(a, 'set_task_status', { taskId: task.id, status: 'waiting' })).ok).toBe(false);
    expect((await k.call(a, 'set_task_status', { taskId: task.id, status: 'waiting', note: 'for CEO answer' })).ok).toBe(true);
    expect(row(task.id).status).toBe('waiting');
    expect((await k.call(a, 'set_task_status', { taskId: task.id, status: 'completed' })).ok).toBe(false);
    expect((await k.call(a, 'set_task_status', { taskId: task.id, status: 'blocked', note: 'need access' })).ok).toBe(true);
    expect(k.events('activity.changed').some((e) => e.employeeId === a.id && e.payload.activity === 'blocked')).toBe(true);
    // after reporting, the agent cannot pull the task back out of review
    t.ctx.tasks.transition(task.id, 'in_progress', a.id);
    t.ctx.tasks.reportCompletion(task.id, a.id, { summary: 's', evidence: [] });
    expect((await k.call(a, 'set_task_status', { taskId: task.id, status: 'in_progress' })).ok).toBe(false);
    expect(row(task.id).status).toBe('awaiting_approval');
  });
});

describe('events, audit, dependencies', () => {
  it('a failed create (capacity) emits no task events and leaves no task', async () => {
    const k = await setup();
    const a = k.hire('Ada', { autonomy: 'manual', maxOpenTasks: 1 });
    mk({ assigneeId: a.id });
    const before = k.events('task.created').length + k.events('task.updated').length;
    const n = (t.ctx.db.raw.prepare('SELECT COUNT(*) AS n FROM tasks').get() as any).n;
    expect(() => mk({ title: 'Second', assigneeId: a.id })).toThrow(expect.objectContaining({ code: 'limit' }));
    expect(k.events('task.created').length + k.events('task.updated').length).toBe(before);
    expect((t.ctx.db.raw.prepare('SELECT COUNT(*) AS n FROM tasks').get() as any).n).toBe(n);
    expect(k.events('limits.hit')).toHaveLength(1);
  });

  it('cancel writes exactly one audit row', async () => {
    const k = await setup();
    const task = mk();
    await t.inject('POST', `/api/tasks/${task.id}/cancel`, {});
    const rows = t.ctx.db.raw.prepare("SELECT action FROM audit_log WHERE target = ? AND action IN ('task.cancel','task.transition')").all(task.id);
    expect(rows).toHaveLength(1);
  });

  it('a cancelled dependency releases; a failed one keeps the task blocked with a note; archived assignee goes to backlog', async () => {
    const k = await setup();
    const a = k.hire('Ada', { autonomy: 'manual' });
    const dep = mk({ title: 'Dep' });
    const dep2 = mk({ title: 'Dep2' });
    const waits = mk({ assigneeId: a.id, dependsOn: [dep.id] });
    const fails = mk({ assigneeId: a.id, dependsOn: [dep2.id] });
    expect(row(waits.id).blocked_by_deps).toBe(1);
    // an unassigned task cannot be in progress (F2); the CEO fails it from blocked
    t.ctx.tasks.transition(dep2.id, 'blocked', 'ceo');
    t.ctx.tasks.transition(dep2.id, 'failed', 'ceo');
    expect(row(fails.id).status).toBe('blocked');
    expect((t.ctx.db.raw.prepare('SELECT note FROM task_history WHERE task_id = ? ORDER BY id DESC').get(fails.id) as any).note).toMatch(/failed/);
    await t.inject('POST', `/api/tasks/${dep.id}/cancel`, {});
    expect(row(waits.id).status).toBe('assigned');
    // assignee leaves before the dependency finishes
    const c = k.hire('Cy', { autonomy: 'manual' });
    const dep3 = mk({ title: 'Dep3' });
    const orphan = mk({ assigneeId: c.id, dependsOn: [dep3.id] });
    t.ctx.db.raw.prepare("UPDATE employees SET status = 'archived' WHERE id = ?").run(c.id);
    await t.inject('POST', `/api/tasks/${dep3.id}/cancel`, {});
    expect(row(orphan.id)).toMatchObject({ status: 'backlog', assignee_id: null });
    expect(acts(orphan.id)).toHaveLength(0);
  });

  it('P6: a paused assignee keeps a released task (queued for when they resume); only an archived one sends it to the backlog', async () => {
    const k = await setup();
    const a = k.hire('Ada', { autonomy: 'autonomous' });
    const dep = mk({ title: 'Dep' });
    const waits = mk({ assigneeId: a.id, dependsOn: [dep.id] });
    t.ctx.orchestrator.pauseEmployee(a.id);
    t.ctx.tasks.cancel(dep.id, 'ceo');
    expect(row(waits.id)).toMatchObject({ status: 'assigned', assignee_id: a.id });
    expect(acts(waits.id).map((x) => x.status)).toEqual(['queued']);
    // un-pausing runs that same turn, once
    t.ctx.orchestrator.resumeEmployee(a.id);
    await t.ctx.orchestrator.onIdle();
    expect(acts(waits.id).map((x) => x.status)).toEqual(['done']);
  });

  it('M-2: employee and task budgets must be above zero when set; empty means no cap', async () => {
    await setup();
    const e = (await t.inject('POST', '/api/employees', { name: 'Ok', role: 'r', provider: 'mock' })).json();
    for (const budgetUsd of [-1, 0]) {
      expect((await t.inject('PATCH', `/api/employees/${e.id}`, { budgetUsd })).statusCode).toBe(400);
      expect((await t.inject('POST', '/api/tasks', { title: 'x', budgetUsd })).statusCode).toBe(400);
    }
    expect((await t.inject('PATCH', `/api/employees/${e.id}`, { budgetUsd: 0.5 })).json().budgetUsd).toBe(0.5);
    expect((await t.inject('PATCH', `/api/employees/${e.id}`, { budgetUsd: null })).json().budgetUsd).toBeNull();
    const tk = (await t.inject('POST', '/api/tasks', { title: 'y', budgetUsd: 1 })).json();
    expect((await t.inject('PATCH', `/api/tasks/${tk.id}`, { budgetUsd: -2 })).statusCode).toBe(400);
  });

  it('F2: the CEO cannot start an unassigned task, nor send a task to review or approval without evidence', async () => {
    const k = await setup();
    const a = k.hire('Ada', { autonomy: 'manual' });
    const loose = mk();
    const r1 = await t.inject('POST', `/api/tasks/${loose.id}/status`, { status: 'in_progress' });
    expect(r1.statusCode).toBe(409);
    expect(r1.json().error.message).toMatch(/assign/i);
    expect(row(loose.id)).toMatchObject({ status: 'backlog', assignee_id: null });
    // assigned without an assignee is harmless (nothing runs) and leads to assign
    expect((await t.inject('POST', `/api/tasks/${loose.id}/status`, { status: 'assigned' })).statusCode).toBe(200);
    expect((await t.inject('POST', `/api/tasks/${loose.id}/status`, { status: 'in_progress' })).statusCode).toBe(409);
    // an assigned task in progress still needs evidence before the CEO moves it to awaiting approval or review
    const owned = mk({ assigneeId: a.id });
    expect((await t.inject('POST', `/api/tasks/${owned.id}/status`, { status: 'in_progress' })).statusCode).toBe(200);
    const r2 = await t.inject('POST', `/api/tasks/${owned.id}/status`, { status: 'awaiting_approval' });
    expect(r2.statusCode).toBe(409);
    expect(r2.json().error.message).toMatch(/evidence/);
    expect((await t.inject('POST', `/api/tasks/${owned.id}/status`, { status: 'in_review' })).statusCode).toBe(409);
    expect((await t.inject('POST', `/api/tasks/${owned.id}/status`, { status: 'completed' })).statusCode).toBe(409);
    expect(row(owned.id).status).toBe('in_progress');
    // with evidence on the task, the CEO may move it on
    t.ctx.db.raw.prepare("INSERT INTO task_evidence (id, task_id, kind, summary, data, created_by, created_at) VALUES ('evd_1', ?, 'note', 'did it', '{}', ?, ?)").run(owned.id, a.id, new Date().toISOString());
    expect((await t.inject('POST', `/api/tasks/${owned.id}/status`, { status: 'awaiting_approval' })).json().status).toBe('awaiting_approval');
  });

  it('a task blocked by the agent itself is not released by dependency completion', async () => {
    const k = await setup();
    const a = k.hire('Ada', { autonomy: 'manual' });
    const dep = mk({ title: 'Dep' });
    const task = mk({ assigneeId: a.id });
    t.ctx.tasks.transition(task.id, 'in_progress', a.id);
    t.ctx.db.raw.prepare('INSERT INTO task_deps (task_id, depends_on_id) VALUES (?, ?)').run(task.id, dep.id);
    t.ctx.tasks.transition(task.id, 'blocked', a.id, 'my own reason');
    t.ctx.tasks.cancel(dep.id, 'ceo');
    expect(row(task.id).status).toBe('blocked');
  });
});
