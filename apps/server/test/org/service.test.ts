import { afterEach, describe, expect, it } from 'vitest';
import { createDepartment, createEmployee, getEmployee, listDepartments, listEmployees } from '../../src/org/repo';
import { buildSystemPrompt } from '../../src/orchestrator/prompt';
import { makeTestApp } from '../helpers/testApp';
import { waitFor } from '../helpers/waitFor';

let t: Awaited<ReturnType<typeof makeTestApp>>;
let other: Awaited<ReturnType<typeof makeTestApp>> | undefined;
afterEach(async () => { await t?.close(); await other?.close(); t = undefined as any; other = undefined; });
const emp = (name: string, extra: object = {}) => createEmployee(t.ctx.db, { name, role: 'r', provider: 'mock', ...extra });
const auditActions = () => (t.ctx.db.raw.prepare('SELECT action FROM audit_log').all() as { action: string }[]).map((r) => r.action);
const eventTypes = () => t.ctx.bus.since(0).map((e) => e.type);

describe('reporting lines', () => {
  it('rejects self, cycles and archived managers; null clears the line', async () => {
    t = await makeTestApp();
    const [a, b, c] = [emp('A'), emp('B'), emp('C')];
    t.ctx.org.setReportsTo(b.id, a.id);
    t.ctx.org.setReportsTo(c.id, b.id);
    expect(() => t.ctx.org.setReportsTo(a.id, a.id)).toThrow(/themselves/);
    expect(() => t.ctx.org.setReportsTo(a.id, c.id)).toThrow(/loop/);
    const gone = emp('Gone', { status: 'archived' });
    expect(() => t.ctx.org.setReportsTo(a.id, gone.id)).toThrow(/archived/);
    expect(() => t.ctx.org.setReportsTo(a.id, 'emp_nope')).toThrow(/does not exist/);
    expect(getEmployee(t.ctx.db, a.id)!.managerId).toBeNull();
    t.ctx.org.setReportsTo(c.id, null);
    expect(getEmployee(t.ctx.db, c.id)!.managerId).toBeNull();
    expect(auditActions()).toContain('org.reports_to');
    expect(eventTypes()).toContain('employee.updated');
  });

  it('PATCH /api/employees/:id with managerId goes through the same checks', async () => {
    t = await makeTestApp();
    const [a, b] = [emp('A'), emp('B')];
    expect((await t.inject('PATCH', `/api/employees/${b.id}`, { managerId: a.id })).statusCode).toBe(200);
    const loop = await t.inject('PATCH', `/api/employees/${a.id}`, { managerId: b.id });
    expect(loop.statusCode).toBe(400);
    expect(loop.json().error.message).toMatch(/loop/);
    expect((await t.inject('PATCH', `/api/employees/${a.id}`, { managerId: 'emp_nope' })).statusCode).toBe(400);
  });
});

describe('departments', () => {
  it('rejects parent cycles and unknown ids; a department manager must be an active employee and gains nothing', async () => {
    t = await makeTestApp();
    const a = createDepartment(t.ctx.db, { name: 'A' });
    const b = createDepartment(t.ctx.db, { name: 'B', parentId: a.id });
    expect(() => t.ctx.org.updateDepartment(a.id, { parentId: b.id })).toThrow(/loop/);
    expect(() => t.ctx.org.updateDepartment(a.id, { parentId: a.id })).toThrow(/loop/);
    expect(() => t.ctx.org.updateDepartment(a.id, { parentId: 'dep_nope' })).toThrow(/does not exist/);
    expect(() => t.ctx.org.createDepartment({ name: 'C', parentId: 'dep_nope' })).toThrow(/does not exist/);
    const boss = emp('Boss', { permissionProfile: 'readonly', autonomy: 'manual' });
    const gone = emp('Gone', { status: 'archived' });
    expect(() => t.ctx.org.setManager(a.id, gone.id)).toThrow(/archived/);
    expect(() => t.ctx.org.setManager(a.id, 'emp_nope')).toThrow(/does not exist/);
    const paused = emp('Paused', { status: 'paused' });
    t.ctx.org.setManager(a.id, paused.id);
    expect(listDepartments(t.ctx.db).find((d) => d.id === a.id)!.managerId).toBe(paused.id);
    t.ctx.org.setManager(a.id, boss.id);
    expect(listDepartments(t.ctx.db).find((d) => d.id === a.id)!.managerId).toBe(boss.id);
    const after = getEmployee(t.ctx.db, boss.id)!;
    expect([after.permissionProfile, after.autonomy, after.permissions]).toEqual(['readonly', 'manual', {}]);
  });

  it('create, rename, instructions and budget write audit rows and events; duplicate names are 409', async () => {
    t = await makeTestApp();
    const r = await t.inject('POST', '/api/departments', { name: 'Labs' });
    const id = r.json().id as string;
    expect((await t.inject('POST', '/api/departments', { name: 'Labs' })).statusCode).toBe(409);
    t.ctx.org.renameDepartment(id, 'Lab');
    t.ctx.org.setInstructions('department', id, 'Be careful.');
    t.ctx.org.setBudget('department', id, 25);
    t.ctx.org.setInstructions('company', '', 'Company rule.');
    t.ctx.org.setBudget('company', '', 100);
    const d = listDepartments(t.ctx.db)[0]!;
    expect([d.name, d.instructions, d.budgetUsd]).toEqual(['Lab', 'Be careful.', 25]);
    expect(eventTypes()).toEqual(expect.arrayContaining(['department.created', 'department.updated', 'org.updated']));
    expect(auditActions()).toEqual(expect.arrayContaining(['department.create', 'department.update', 'company.update']));
  });

  it('department instructions appear in the system prompt', async () => {
    t = await makeTestApp();
    const dep = t.ctx.org.createDepartment({ name: 'Eng' });
    t.ctx.org.setInstructions('department', dep.id, 'Write tests first.');
    const e = emp('Ada', { departmentId: dep.id });
    expect(buildSystemPrompt(t.ctx, e, { id: 'act_x' } as any)).toContain('Write tests first.');
  });

  it('archiving a non-empty department without moveTo is 409; with moveTo members move first', async () => {
    t = await makeTestApp();
    const [a, b] = [createDepartment(t.ctx.db, { name: 'A' }), createDepartment(t.ctx.db, { name: 'B' })];
    const e = emp('Ada', { departmentId: a.id });
    const no = await t.inject('POST', `/api/departments/${a.id}/archive`, {});
    expect(no.statusCode).toBe(409);
    expect(no.json().error.code).toBe('conflict');
    expect(listDepartments(t.ctx.db)).toHaveLength(2);
    expect((await t.inject('POST', `/api/departments/${a.id}/archive`, { moveTo: a.id })).statusCode).toBe(400);
    expect((await t.inject('POST', `/api/departments/${a.id}/archive`, { moveTo: b.id })).statusCode).toBe(200);
    expect(getEmployee(t.ctx.db, e.id)!.departmentId).toBe(b.id);
    expect(listDepartments(t.ctx.db).map((d) => d.id)).toEqual([b.id]);
    expect((await t.inject('POST', `/api/departments/${b.id}/archive`, { moveTo: 'dep_nope' })).statusCode).toBe(400);
    expect(eventTypes()).toContain('department.archived');
  });

  it('moves several employees at once and rejects archived targets', async () => {
    t = await makeTestApp();
    const dep = createDepartment(t.ctx.db, { name: 'A' });
    const [x, y] = [emp('X'), emp('Y')];
    const r = await t.inject('POST', '/api/employees/move', { employeeIds: [x.id, y.id], departmentId: dep.id });
    expect(r.statusCode).toBe(200);
    expect(listEmployees(t.ctx.db).map((e) => e.departmentId)).toEqual([dep.id, dep.id]);
    expect((await t.inject('POST', '/api/employees/move', { employeeIds: [x.id], departmentId: 'dep_nope' })).statusCode).toBe(400);
    const old = createDepartment(t.ctx.db, { name: 'Old' });
    t.ctx.org.archiveDepartment(old.id);
    const r2 = await t.inject('POST', '/api/employees/move', { employeeIds: [x.id], departmentId: old.id });
    expect(r2.statusCode).toBe(400);
    expect(r2.json().error.message).toMatch(/does not exist/);
    // a failed batch moves nobody and announces nothing
    const gone = emp('Gone', { status: 'archived' });
    const before = eventTypes().length;
    const other2 = createDepartment(t.ctx.db, { name: 'Other' });
    expect((await t.inject('POST', '/api/employees/move', { employeeIds: [x.id, gone.id], departmentId: other2.id })).statusCode).toBe(409);
    expect(getEmployee(t.ctx.db, x.id)!.departmentId).toBe(dep.id);
    expect(eventTypes().length).toBe(before);
  });
});

describe('archiving an employee stops their work', () => {
  it('DELETE and PATCH status archived cancel queued and running activations', async () => {
    t = await makeTestApp();
    const [a, b] = [emp('A'), emp('B')];
    t.mock.script(a.id, [{ delayMs: 60_000 }]);
    const act = t.ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: 'work' })!;
    await waitFor(() => (t.ctx.db.raw.prepare('SELECT status FROM activations WHERE id = ?').get(act.id) as any).status === 'running');
    expect((await t.inject('DELETE', `/api/employees/${a.id}`)).statusCode).toBe(200);
    await waitFor(() => (t.ctx.db.raw.prepare('SELECT status FROM activations WHERE id = ?').get(act.id) as any).status === 'cancelled');
    expect(auditActions()).toContain('employee.stop');

    t.mock.script(b.id, [{ delayMs: 60_000 }]);
    const act2 = t.ctx.orchestrator.enqueue({ employeeId: b.id, reason: 'manual', input: 'work' })!;
    await waitFor(() => (t.ctx.db.raw.prepare('SELECT status FROM activations WHERE id = ?').get(act2.id) as any).status === 'running');
    expect((await t.inject('PATCH', `/api/employees/${b.id}`, { status: 'archived' })).statusCode).toBe(200);
    await waitFor(() => (t.ctx.db.raw.prepare('SELECT status FROM activations WHERE id = ?').get(act2.id) as any).status === 'cancelled');
  });
});

describe('archiving people and departments', () => {
  it('archiving an employee is idempotent and clears them as department manager', async () => {
    t = await makeTestApp();
    const dep = createDepartment(t.ctx.db, { name: 'A' });
    const boss = emp('Boss');
    t.ctx.org.setManager(dep.id, boss.id);
    await t.ctx.org.archiveEmployee(boss.id);
    expect(listDepartments(t.ctx.db)[0]!.managerId).toBeNull();
    const n = auditActions().filter((a) => a === 'employee.archive').length;
    await t.ctx.org.archiveEmployee(boss.id);
    expect(auditActions().filter((a) => a === 'employee.archive').length).toBe(n);
    expect(n).toBe(1);
  });

  it('archiving a department audits and announces the sub-departments it re-parents; names are unique ignoring case', async () => {
    t = await makeTestApp();
    const top = createDepartment(t.ctx.db, { name: 'Top' });
    const mid = createDepartment(t.ctx.db, { name: 'Mid', parentId: top.id });
    const low = createDepartment(t.ctx.db, { name: 'Low', parentId: mid.id });
    t.ctx.org.archiveDepartment(mid.id);
    expect(listDepartments(t.ctx.db).find((d) => d.id === low.id)!.parentId).toBe(top.id);
    expect(eventTypes()).toContain('department.updated');
    expect(auditActions().filter((a) => a === 'department.update')).toHaveLength(1);
    expect((await t.inject('POST', '/api/departments', { name: ' top ' })).statusCode).toBe(409);
  });
});

describe('export and import', () => {
  async function seeded() {
    t = await makeTestApp();
    t.ctx.org.updateCompany({ name: 'Acme', instructions: 'Rule', budgetUsd: 50 });
    const eng = t.ctx.org.createDepartment({ name: 'Engineering' });
    const ops = t.ctx.org.createDepartment({ name: 'Ops', parentId: eng.id });
    t.ctx.org.setInstructions('department', eng.id, 'Test first.');
    const lead = emp('Lead', { departmentId: eng.id, permissionProfile: 'builder', autonomy: 'autonomous' });
    const dev = emp('Dev', { departmentId: eng.id });
    const dev2 = emp('Dev', { departmentId: ops.id });
    emp('Retired', { status: 'archived' });
    t.ctx.org.setReportsTo(dev.id, lead.id);
    t.ctx.org.setReportsTo(dev2.id, dev.id);
    t.ctx.org.setManager(eng.id, lead.id);
    return t.ctx.org.exportOrg();
  }
  const shape = (c: typeof t.ctx) => {
    const emps = listEmployees(c.db);
    const dep = new Map(listDepartments(c.db).map((d) => [d.id, d]));
    const name = (id: string | null) => (id ? emps.find((e) => e.id === id)?.name ?? '?' : null);
    return {
      departments: listDepartments(c.db).map((d) => [d.name, d.instructions, d.parentId ? dep.get(d.parentId)!.name : null, name(d.managerId)]),
      employees: emps.map((e) => [e.name, e.departmentId ? dep.get(e.departmentId)!.name : null, name(e.managerId), e.permissionProfile, e.autonomy]),
    };
  };

  it('exports versioned JSON with no ids, secrets, history or sessions', async () => {
    const out = await seeded();
    expect(out.version).toBe(1);
    expect(out.company).toEqual({ name: 'Acme', instructions: 'Rule', budgetUsd: 50 });
    expect(out.employees.map((e) => e.name)).toEqual(['Lead', 'Dev', 'Dev']);
    const text = JSON.stringify(out);
    expect(text).not.toMatch(/emp_|dep_|ses_|act_|msg_/);
    expect(Object.keys(out).sort()).toEqual(['company', 'departments', 'employees', 'reporting', 'version']);
  });

  it('export then import (replace) into an empty company reproduces departments, employees and reporting', async () => {
    const out = await seeded();
    const before = shape(t.ctx);
    other = await makeTestApp();
    const res = await other.inject('POST', '/api/org/import', { mode: 'replace', org: out, confirm: true });
    expect(res.statusCode).toBe(200);
    expect(shape(other.ctx)).toEqual(before);
    expect(other.ctx.org.exportOrg()).toEqual(out);
  });

  it('an export from an older build with an employee budget of 0 imports as "no budget"', async () => {
    const out = await seeded();
    const old = { ...out, employees: out.employees.map((e) => ({ ...e, budgetUsd: 0 })) };
    other = await makeTestApp();
    const res = await other.inject('POST', '/api/org/import', { mode: 'replace', org: old, confirm: true });
    expect(res.statusCode).toBe(200);
    expect(listEmployees(other.ctx.db).map((e) => e.budgetUsd)).toEqual([null, null, null]);
  });

  it('preview lists escalations; import needs confirm when there are any and audits each', async () => {
    const out = await seeded();
    other = await makeTestApp();
    const prev = (await other.inject('POST', '/api/org/import/preview', { mode: 'merge', org: out })).json();
    expect(prev.escalations).toEqual([expect.objectContaining({ employee: 'Lead', permissionProfile: 'builder', autonomy: 'autonomous' })]);
    expect(prev.employeesToAdd).toHaveLength(3);
    expect(listEmployees(other.ctx.db)).toHaveLength(0);
    const no = await other.inject('POST', '/api/org/import', { mode: 'merge', org: out });
    expect(no.statusCode).toBe(409);
    expect(listEmployees(other.ctx.db)).toHaveLength(0);
    expect((await other.inject('POST', '/api/org/import', { mode: 'merge', org: out, confirm: true })).statusCode).toBe(200);
    const acts = (other.ctx.db.raw.prepare('SELECT action FROM audit_log').all() as { action: string }[]).map((r) => r.action);
    expect(acts).toContain('org.import.escalation');
    expect(other.ctx.bus.since(0).map((e) => e.type)).toContain('org.updated');
  });

  it('merge adds only what is missing by name and updates reporting; unknown keys and cycles are refused', async () => {
    const out = await seeded();
    const again = await t.inject('POST', '/api/org/import', { mode: 'merge', org: out, confirm: true });
    expect(again.statusCode).toBe(200);
    expect(listEmployees(t.ctx.db)).toHaveLength(3);
    expect(listDepartments(t.ctx.db)).toHaveLength(2);
    expect((await t.inject('POST', '/api/org/import', { mode: 'merge', org: { ...out, extra: 1 } })).statusCode).toBe(400);
    const cyc = { ...out, reporting: [{ employee: 'Lead', manager: 'Dev' }] };
    const r = await t.inject('POST', '/api/org/import', { mode: 'merge', org: cyc, confirm: true });
    expect(r.statusCode).toBe(400);
    expect(r.json().error.message).toMatch(/loop/);
  });

  it('merge matches names ignoring case and spaces and says which ones keep their settings', async () => {
    const out = await seeded();
    const shouty = { ...out, departments: out.departments.map((d) => ({ ...d, name: ` ${d.name.toUpperCase()} `.trim() })),
      employees: out.employees.map((e) => ({ ...e, name: e.name.toUpperCase(), ref: e.ref!.toUpperCase(), department: e.department?.toUpperCase() ?? null })),
      reporting: out.reporting.map((r) => ({ employee: r.employee.toUpperCase(), manager: r.manager.toUpperCase() })),
      };
    const r = await t.inject('POST', '/api/org/import/preview', { mode: 'merge', org: shouty });
    expect(r.json()).toMatchObject({ departmentsToAdd: [], employeesToAdd: [], escalations: [] });
    expect(r.json().employeesKept).toHaveLength(3);
    expect(r.json().departmentsKept).toHaveLength(2);
  });

  it('replace is refused while work is running or queued, and archives rather than deletes', async () => {
    const out = await seeded();
    const lead = listEmployees(t.ctx.db).find((e) => e.name === 'Lead')!;
    t.mock.script(lead.id, [{ delayMs: 60_000 }]);
    t.ctx.orchestrator.enqueue({ employeeId: lead.id, reason: 'manual', input: 'work' });
    const busy = await t.inject('POST', '/api/org/import', { mode: 'replace', org: out, confirm: true });
    expect(busy.statusCode).toBe(409);
    await t.ctx.orchestrator.stopAll('test');
    expect((await t.inject('POST', '/api/org/import', { mode: 'replace', org: out, confirm: true })).statusCode).toBe(200);
    expect(listEmployees(t.ctx.db, { includeArchived: true }).filter((e) => e.status === 'archived').length).toBeGreaterThanOrEqual(4);
    expect(listEmployees(t.ctx.db)).toHaveLength(3);
  });
});

describe('archived teams are read-only', () => {
  it('REST and agent tools cannot post to an archived team channel', async () => {
    t = await makeTestApp();
    const [a, b] = [emp('A'), emp('B')];
    const team = t.ctx.org.createTeam('Tiger', [a.id, b.id]);
    expect((await t.inject('POST', '/api/messages', { channelId: team.id, body: 'hi', type: 'broadcast' })).statusCode).toBe(201);
    t.ctx.org.archiveTeam(team.id);
    const r = await t.inject('POST', '/api/messages', { channelId: team.id, body: 'hi again' });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatchObject({ code: 'conflict', message: expect.stringMatching(/read-only/) });
    expect(() => t.ctx.messaging.broadcast({ senderId: a.id, channelId: team.id, body: 'x' })).toThrow(/read-only/);
    expect(() => t.ctx.messaging.createThread({ channelId: team.id, subject: 's' })).toThrow(/read-only/);
    const thread = t.ctx.messaging.channelMessages(team.id)[0]!.threadId;
    expect(() => t.ctx.messaging.send({ senderId: a.id, recipientId: b.id, channelId: team.id, threadId: thread, type: 'chat', body: 'x' })).toThrow(/read-only/);
  });
});

describe('teams', () => {
  it('creates a group channel with members and project rows, lists and archives it', async () => {
    t = await makeTestApp();
    const [a, b] = [emp('A'), emp('B')];
    const prj = (await t.inject('POST', '/api/projects', { name: 'P' })).json();
    const team = t.ctx.org.createTeam('Tiger team', [a.id, b.id], prj.id);
    expect(team.members).toEqual([a.id, b.id]);
    expect(team.archivedAt).toBeNull();
    const rows = t.ctx.db.raw.prepare('SELECT employee_id FROM project_members WHERE project_id = ?').all(prj.id);
    expect(rows).toHaveLength(2);
    expect(t.ctx.org.listTeams()).toHaveLength(1);
    expect(() => t.ctx.org.createTeam('x', ['emp_nope'])).toThrow(/does not exist/);
    t.ctx.org.archiveTeam(team.id);
    expect(t.ctx.org.listTeams()).toHaveLength(0);
    expect(t.ctx.org.listTeams({ includeArchived: true })[0]!.archivedAt).not.toBeNull();
    expect((await t.inject('POST', '/api/teams', { name: 'Two', memberIds: [a.id] })).statusCode).toBe(201);
  });
});
