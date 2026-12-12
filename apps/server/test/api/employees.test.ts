import { afterEach, describe, expect, it } from 'vitest';
import { suggestDepartment } from '../../src/org/departments';
import { createDepartment, createEmployee } from '../../src/org/repo';
import { makeTestApp } from '../helpers/testApp';

let t: Awaited<ReturnType<typeof makeTestApp>>;
afterEach(async () => { await t?.close(); t = undefined as any; });
const count = (table: string) => (t.ctx.db.raw.prepare(`SELECT COUNT(*) c FROM ${table}`).get() as { c: number }).c;
const hire = (b: object = { name: 'Alex', role: 'Senior Python Engineer for the backend', provider: 'mock' }) =>
  t.inject('POST', '/api/employees', b);

describe('employees api', () => {
  it('a partial PATCH never resets unsent fields (zod .partial() defaults)', async () => {
    t = await makeTestApp();
    const dep = createDepartment(t.ctx.db, { name: 'Labs' });
    const boss = createEmployee(t.ctx.db, { name: 'Boss', role: 'r', provider: 'mock' });
    const full = {
      name: 'Probe', role: 'r', provider: 'mock' as const, title: 'T', instructions: 'I', permissionProfile: 'builder' as const,
      autonomy: 'autonomous' as const, budgetUsd: 5, maxOpenTasks: 9, model: 'm', permissions: { a: 1 }, avatar: { x: 1 },
      departmentId: dep.id, managerId: boss.id,
    };
    // paused while a CEO message waits, then archived: a reset status would wake it up and enqueue a turn
    const archived0 = createEmployee(t.ctx.db, { ...full, status: 'paused' });
    t.ctx.messaging.send({ senderId: 'ceo', recipientId: archived0.id, type: 'chat', body: 'waiting' });
    t.ctx.db.raw.prepare("UPDATE employees SET status = 'archived' WHERE id = ?").run(archived0.id);
    const archived = { ...archived0, status: 'archived' as const };
    const before = t.ctx.db.raw.prepare('SELECT COUNT(*) c FROM audit_log').get() as { c: number };

    const r = await t.inject('PATCH', `/api/employees/${archived.id}`, { name: 'Renamed' });
    expect(r.statusCode).toBe(200);
    const { updatedAt: _u1, workState: _w, ...after } = r.json(); // workState is computed, not stored (P0 item 2)
    const { updatedAt: _u2, ...orig } = { ...archived, departmentName: 'Labs' };
    expect(after).toEqual({ ...orig, name: 'Renamed' });
    const rows = t.ctx.db.raw.prepare("SELECT detail FROM audit_log WHERE action = 'employee.update'").all() as { detail: string }[];
    expect(rows).toHaveLength(1);
    expect(Object.keys(JSON.parse(rows[0]!.detail))).toEqual(['name']);
    expect((t.ctx.db.raw.prepare('SELECT COUNT(*) c FROM audit_log').get() as { c: number }).c).toBe(before.c + 1);
    expect(count('activations')).toBe(0);

    // pausing keeps the department and the rest
    const active = createEmployee(t.ctx.db, { ...full, name: 'Active' });
    const p = (await t.inject('PATCH', `/api/employees/${active.id}`, { status: 'paused' })).json();
    expect(p).toMatchObject({ status: 'paused', departmentId: dep.id, managerId: boss.id, autonomy: 'autonomous', permissionProfile: 'builder', title: 'T', maxOpenTasks: 9 });
  });


  it('hire is free: creates a row, suggests Engineering, no session or activation', async () => {
    t = await makeTestApp();
    const r = await hire();
    expect(r.statusCode).toBe(201);
    const e = r.json();
    expect(e.departmentName).toBe('Engineering');
    expect(e.permissionProfile).toBe('standard');
    expect(count('sessions')).toBe(0);
    expect(count('activations')).toBe(0);
    expect(t.ctx.bus.since(0).map((x) => x.type)).toContain('employee.created');
    expect(count('audit_log')).toBe(1);
    // second hire reuses the department
    await hire();
    expect((await t.inject('GET', '/api/departments')).json().filter((d: any) => d.name === 'Engineering')).toHaveLength(1);
  });

  it('rejects invalid bodies with validation', async () => {
    t = await makeTestApp();
    const r = await hire({ name: '', role: 'x', provider: 'mock' });
    expect(r.statusCode).toBe(400);
    expect(r.json().error.code).toBe('validation');
    expect((await hire({ name: 'A', role: 'x', provider: 'mock', departmentId: 'dep_missing' })).statusCode).toBe(400);
  });

  it('get / list / 404', async () => {
    t = await makeTestApp();
    const e = (await hire()).json();
    expect((await t.inject('GET', `/api/employees/${e.id}`)).json().name).toBe('Alex');
    expect((await t.inject('GET', '/api/employees')).json()).toHaveLength(1);
    const r = await t.inject('GET', '/api/employees/emp_nope');
    expect(r.statusCode).toBe(404);
    expect(r.json().error.code).toBe('not_found');
  });

  it('PATCH validates, rejects unknown keys, and audits old/new values', async () => {
    t = await makeTestApp();
    const e = (await hire()).json();
    const bad = await t.inject('PATCH', `/api/employees/${e.id}`, { hacker: 1 });
    expect(bad.statusCode).toBe(400);
    expect((await t.inject('PATCH', `/api/employees/${e.id}`, { autonomy: 'wild' })).statusCode).toBe(400);
    expect((await t.inject('PATCH', `/api/employees/${e.id}`, { permissionProfile: 'builder', title: 'Lead' })).statusCode).toBe(409);
    const ok = await t.inject('PATCH', `/api/employees/${e.id}`, { permissionProfile: 'builder', title: 'Lead', confirmEscalation: true });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().permissionProfile).toBe('builder');
    const row = t.ctx.db.raw.prepare("SELECT detail FROM audit_log WHERE action = 'employee.update'").get() as { detail: string };
    expect(JSON.parse(row.detail).permissionProfile).toEqual({ old: 'standard', new: 'builder' });
    expect(t.ctx.bus.since(0).map((x) => x.type)).toContain('employee.updated');
  });

  it('DELETE archives by default; hard delete removes; running session blocks hard delete', async () => {
    t = await makeTestApp();
    const a = (await hire()).json();
    const r = await t.inject('DELETE', `/api/employees/${a.id}`);
    expect(r.json().status).toBe('archived');
    expect((await t.inject('GET', '/api/employees')).json()).toHaveLength(0);
    expect((await t.inject('GET', '/api/employees?archived=1')).json()).toHaveLength(1);
    expect(t.ctx.bus.since(0).map((x) => x.type)).toContain('employee.archived');

    const b = (await hire()).json();
    t.ctx.db.raw.prepare("INSERT INTO sessions (id, employee_id, provider, status, started_at) VALUES ('ses_1', ?, 'mock', 'running', 'x')").run(b.id);
    const blocked = await t.inject('DELETE', `/api/employees/${b.id}?hard=1`);
    expect(blocked.statusCode).toBe(409);

    const c = (await hire()).json();
    expect((await t.inject('DELETE', `/api/employees/${c.id}?hard=1`)).statusCode).toBe(204);
    expect((await t.inject('GET', `/api/employees/${c.id}`)).statusCode).toBe(404);
  });

  it('hard delete of an employee with a session row returns 409 (foreign keys on)', async () => {
    t = await makeTestApp();
    const e = (await hire()).json();
    t.ctx.db.raw.prepare("INSERT INTO sessions (id, employee_id, provider, status, started_at) VALUES ('ses_2', ?, 'mock', 'stopped', 'x')").run(e.id);
    expect((await t.inject('DELETE', `/api/employees/${e.id}?hard=1`)).statusCode).toBe(409);
  });

  it('import and duplicate audit permission fields', async () => {
    t = await makeTestApp();
    const imp = await t.inject('POST', '/api/employees/import', {
      employee: { name: 'Eve', role: 'Engineer', provider: 'mock', permissionProfile: 'builder', autonomy: 'autonomous' }, confirmEscalation: true,
    });
    await t.inject('POST', `/api/employees/${imp.json().id}/duplicate`, { confirmEscalation: true });
    const rows = t.ctx.db.raw.prepare("SELECT action, detail FROM audit_log WHERE action IN ('employee.import','employee.duplicate') ORDER BY rowid").all() as { action: string; detail: string }[];
    expect(rows).toHaveLength(2);
    for (const r of rows) {
      const d = JSON.parse(r.detail);
      expect(d.permissionProfile).toBe('builder');
      expect(d.autonomy).toBe('autonomous');
    }
  });

  it('duplicate makes a new id named "(copy)"', async () => {
    t = await makeTestApp();
    const e = (await hire()).json();
    const d = (await t.inject('POST', `/api/employees/${e.id}/duplicate`)).json();
    expect(d.id).not.toBe(e.id);
    expect(d.name).toBe('Alex (copy)');
    expect(d.role).toBe(e.role);
  });

  it('export then import round-trips without ids', async () => {
    t = await makeTestApp();
    const e = (await hire()).json();
    const exp = (await t.inject('GET', `/api/employees/${e.id}/export`)).json();
    expect(exp.id).toBeUndefined();
    expect(exp.departmentId).toBeUndefined();
    expect(exp.departmentName).toBe('Engineering');
    const imp = await t.inject('POST', '/api/employees/import', { employee: exp });
    expect(imp.statusCode).toBe(201);
    const n = imp.json();
    expect(n.id).not.toBe(e.id);
    expect(n.name).toBe('Alex');
    expect(n.departmentName).toBe('Engineering');
    expect(n.permissionProfile).toBe('standard');
  });
});

describe('departments, settings, bootstrap, events', () => {
  it('creates departments (trimmed, unique) and patches', async () => {
    t = await makeTestApp();
    const d = await t.inject('POST', '/api/departments', { name: '  Labs ' });
    expect(d.statusCode).toBe(201);
    expect(d.json().name).toBe('Labs');
    expect((await t.inject('POST', '/api/departments', { name: 'Labs' })).statusCode).toBe(409);
    const p = await t.inject('PATCH', `/api/departments/${d.json().id}`, { description: 'R&D' });
    expect(p.json().description).toBe('R&D');
    expect((await t.inject('PATCH', '/api/departments/dep_x', { description: 'x' })).statusCode).toBe(404);
  });

  it('settings get/patch validates', async () => {
    t = await makeTestApp();
    expect((await t.inject('GET', '/api/settings')).json().defaultProvider).toBe('mock');
    expect((await t.inject('PATCH', '/api/settings', { maxStepsPerTurn: 20 })).json().maxStepsPerTurn).toBe(20);
    expect((await t.inject('PATCH', '/api/settings', { maxStepsPerTurn: -1 })).statusCode).toBe(400);
    expect((await t.inject('PATCH', '/api/settings', { bogus: 1 })).statusCode).toBe(400);
  });

  it('a partial settings patch changes only the keys sent (schema defaults do not reset the rest)', async () => {
    t = await makeTestApp({ settings: { maxConcurrentAgents: 4 } });
    const after = (await t.inject('PATCH', '/api/settings', { maxStepsPerTurn: 20 })).json();
    expect(after).toMatchObject({ maxStepsPerTurn: 20, maxConcurrentAgents: 4, defaultProvider: 'mock', overridden: [] });
    const row = t.ctx.db.raw.prepare("SELECT value FROM settings WHERE key = 'defaultProvider'").get() as { value: string };
    expect(row.value).toBe('"mock"');
  });

  it('bootstrap and events', async () => {
    t = await makeTestApp();
    await hire();
    const b = (await t.inject('GET', '/api/bootstrap')).json();
    expect(b.employees).toHaveLength(1);
    expect(b.company.name).toBeTruthy();
    expect(b.seq).toBeGreaterThan(0);
    const ev = (await t.inject('GET', '/api/events?since=0')).json();
    expect(ev.events[0].type).toBe('employee.created');
    expect((await t.inject('GET', `/api/events?since=${b.seq}`)).json().events).toHaveLength(0);
  });
});

describe('suggestDepartment', () => {
  it.each([
    ['Senior Python Engineer', 'Engineering'], ['Market Researcher', 'Research'], ['Security tester', 'Quality Assurance'],
    ['Project Manager', 'Operations'], ['Head of Sales', 'Business'], ['Chief of Staff', 'Executive'],
    ['Pentester', 'Quality Assurance'], ['Webdeveloper', 'Engineering'], ['Poet', 'General'],
  ])('%s -> %s', (role, dep) => expect(suggestDepartment(role)).toBe(dep));
});
