import { afterEach, describe, expect, it, vi } from 'vitest';
import { listEmployees } from '../../src/org/repo';
import { makeTestApp } from '../helpers/testApp';

let t: Awaited<ReturnType<typeof makeTestApp>>;
afterEach(async () => { vi.useRealTimers(); await t?.close(); t = undefined as any; });

const plan = async (text: string) => (await t.inject('POST', '/api/commands/plan', { text })).json();
const names = () => listEmployees(t.ctx.db).map((e) => e.name);
const auditRows = (action: string) =>
  (t.ctx.db.raw.prepare('SELECT target, detail FROM audit_log WHERE action = ? ORDER BY seq').all(action) as { target: string; detail: string }[])
    .map((r) => ({ target: r.target, detail: JSON.parse(r.detail) }));

describe('POST /api/commands/plan', () => {
  it('returns a stored plan with a summary and the confirmation it needs', async () => {
    t = await makeTestApp();
    const p = await plan('Hire two QA testers.');
    expect(p.planId).toMatch(/^pln_/);
    expect(p.actions).toHaveLength(2);
    expect(p).toMatchObject({ requiresConfirm: true, reason: 'expensive' });
    expect(p.summary).toMatch(/2/);
    expect(names()).toEqual([]); // planning never changes anything
  });

  it('answers text it does not understand with three suggestions, and stores nothing', async () => {
    t = await makeTestApp();
    const r = await t.inject('POST', '/api/commands/plan', { text: 'make me a sandwich' });
    expect(r.statusCode).toBe(200);
    expect(r.json().error).toMatch(/not understood/i);
    expect(r.json().suggestions).toHaveLength(3);
    expect((await t.inject('POST', '/api/commands/plan', { text: '' })).statusCode).toBe(400);
  });
});

describe('POST /api/commands/execute', () => {
  it('a plan that needs confirmation is refused without it (409), and stays usable', async () => {
    t = await makeTestApp();
    const p = await plan('Hire two QA testers.');
    const refused = await t.inject('POST', '/api/commands/execute', { planId: p.planId });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.code).toBe('confirmation_required');
    expect(names()).toEqual([]);
    const ok = await t.inject('POST', '/api/commands/execute', { planId: p.planId, confirm: true });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().ok).toBe(true);
    expect(names().sort()).toEqual(['QA Tester 1', 'QA Tester 2']);
  });

  it('a plan can be executed once only', async () => {
    t = await makeTestApp();
    const p = await plan('Create a research department.');
    expect((await t.inject('POST', '/api/commands/execute', { planId: p.planId })).statusCode).toBe(200);
    expect((await t.inject('POST', '/api/commands/execute', { planId: p.planId })).statusCode).toBe(404);
    expect((t.ctx.db.raw.prepare("SELECT COUNT(*) c FROM departments WHERE name = 'Research'").get() as { c: number }).c).toBe(1);
    expect((await t.inject('POST', '/api/commands/execute', { planId: 'pln_nope' })).statusCode).toBe(404);
  });

  it('a plan expires after five minutes (410)', async () => {
    t = await makeTestApp();
    vi.useFakeTimers({ toFake: ['Date'] });
    const p = await plan('Create a research department.');
    vi.setSystemTime(Date.now() + 5 * 60_000 + 1000);
    const r = await t.inject('POST', '/api/commands/execute', { planId: p.planId });
    expect(r.statusCode).toBe(410);
    expect(t.ctx.db.raw.prepare("SELECT 1 FROM departments WHERE name = 'Research'").get()).toBeUndefined();
  });

  it('a hire above the standard profile passes confirmEscalation only once confirmed', async () => {
    t = await makeTestApp();
    const p = await plan('Hire a python developer');
    expect(p).toMatchObject({ requiresConfirm: true, reason: 'permission' });
    expect((await t.inject('POST', '/api/commands/execute', { planId: p.planId })).statusCode).toBe(409);
    expect(names()).toEqual([]);
    const ok = await t.inject('POST', '/api/commands/execute', { planId: p.planId, confirm: true });
    expect(ok.json().ok).toBe(true);
    const [e] = listEmployees(t.ctx.db);
    expect(e).toMatchObject({ name: 'Python Developer 1', permissionProfile: 'builder' });
    // the hire route itself recorded the confirmed escalation
    expect(auditRows('employee.hire')[0]!.detail.escalationsConfirmed).toHaveLength(1);
  });

  it('every executed action is audited with the original text', async () => {
    t = await makeTestApp();
    const text = 'Hire a QA tester please.';
    const p = await plan(text);
    // U9: even a single standard hire is previewed, so running it needs the confirmation
    expect(p).toMatchObject({ requiresConfirm: true, reason: 'hire' });
    expect((await t.inject('POST', '/api/commands/execute', { planId: p.planId })).statusCode).toBe(409);
    await t.inject('POST', '/api/commands/execute', { planId: p.planId, confirm: true });
    const rows = auditRows('command.action');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.detail).toMatchObject({ text, action: 'hire', ok: true });
    expect(auditRows('command.execute')[0]!.detail).toMatchObject({ text, planId: p.planId, confirmed: true, ok: true });
  });

  it('runs the rest of the verbs through the normal routes', async () => {
    t = await makeTestApp();
    await t.inject('POST', '/api/employees', { name: 'Omar Reyes', role: 'Backend', provider: 'mock', templateId: 'security_engineer' });
    const depPlan = await plan('Create a design department');
    await t.inject('POST', '/api/commands/execute', { planId: depPlan.planId });
    const task = await plan('Have the security engineer review the backend');
    const done = await t.inject('POST', '/api/commands/execute', { planId: task.planId });
    expect(done.json().ok).toBe(true);
    const tasks = (await t.inject('GET', '/api/tasks')).json();
    expect(tasks.map((x: { title: string }) => x.title)).toContain('Review the backend');
    const msg = await plan('message Omar hello there');
    expect((await t.inject('POST', '/api/commands/execute', { planId: msg.planId })).json().ok).toBe(true);
    const stop = await plan('stop Omar');
    expect((await t.inject('POST', '/api/commands/execute', { planId: stop.planId })).statusCode).toBe(409);
    expect((await t.inject('POST', '/api/commands/execute', { planId: stop.planId, confirm: true })).json().ok).toBe(true);
    const all = await plan('Stop all running agents.');
    expect(all.requiresConfirm).toBe(true);
    expect((await t.inject('POST', '/api/commands/execute', { planId: all.planId, confirm: true })).json().ok).toBe(true);
  });

  it('assigning a project to a team adds its members and assigns no tasks', async () => {
    t = await makeTestApp();
    const dep = (await t.inject('POST', '/api/departments', { name: 'Engineering' })).json();
    const e = (await t.inject('POST', '/api/employees', { name: 'Omar', role: 'r', provider: 'mock', departmentId: dep.id })).json();
    const prj = (await t.inject('POST', '/api/projects', { name: 'Website' })).json();
    const task = (await t.inject('POST', '/api/tasks', { title: 'Backlog item', projectId: prj.id })).json();
    const p = await plan('Assign the website project to the engineering team.');
    expect((await t.inject('POST', '/api/commands/execute', { planId: p.planId })).json().ok).toBe(true);
    expect((await t.inject('GET', `/api/projects/${prj.id}`)).json().members).toEqual([{ employeeId: e.id, role: 'member' }]);
    expect((await t.inject('GET', `/api/tasks/${task.id}`)).json().assigneeId ?? null).toBeNull();
  });

  it('a failing action stops the plan and reports it', async () => {
    t = await makeTestApp();
    const p = await plan('Create a research department.');
    await t.inject('POST', '/api/departments', { name: 'Research' }); // created by someone else after planning
    const r = await t.inject('POST', '/api/commands/execute', { planId: p.planId });
    expect(r.statusCode).toBe(200);
    expect(r.json().ok).toBe(false);
    expect(r.json().results[0].error).toBeTruthy();
    expect(auditRows('command.action')[0]!.detail).toMatchObject({ ok: false });
  });

  it('a meeting plan is acknowledged and returns where to open the form', async () => {
    t = await makeTestApp();
    const p = await plan('Organize an architecture meeting.');
    const r = (await t.inject('POST', '/api/commands/execute', { planId: p.planId })).json();
    expect(r.ok).toBe(true);
    expect(r.results[0].open).toMatchObject({ path: '/meetings', meetingType: 'architecture_review' });
  });
});
