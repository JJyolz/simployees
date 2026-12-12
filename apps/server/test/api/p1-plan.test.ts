import { afterAll, afterEach, describe, expect, it } from 'vitest';
import type { AppContext } from '../../src/context';
import { createEmployee } from '../../src/org/repo';
import { fast, type T } from '../tools/setup';
import { cleanupRepos, makeRepo } from '../git/helpers';

/**
 * Team contract: GET /api/bootstrap capabilities, and POST /api/objectives/plan, a draft pipeline for one objective in
 * one project. A draft only: it writes nothing; the CEO submits it with POST /api/workflows.
 */
let t: T;
afterEach(async () => { await t?.close(); t = undefined as any; });
afterAll(cleanupRepos);

const counts = (ctx: AppContext) => Object.fromEntries(['workflows', 'workflow_runs', 'tasks', 'activations', 'messages', 'approvals', 'projects', 'project_members']
  .map((tb) => [tb, (ctx.db.raw.prepare(`SELECT COUNT(*) AS n FROM ${tb}`).get() as { n: number }).n]));

async function company() {
  t = await fast();
  const eng = t.ctx.org.createDepartment({ name: 'Engineering' });
  const qa = t.ctx.org.createDepartment({ name: 'QA' });
  const hire = (name: string, role: string, departmentId: string, managerId?: string) =>
    createEmployee(t.ctx.db, { name, role, title: role, provider: 'mock', departmentId, ...(managerId ? { managerId } : {}) } as never);
  const mia = hire('Mia', 'Engineering manager', eng.id);
  const ivan = hire('Ivan', 'Software engineer', eng.id, mia.id);
  const vera = hire('Vera', 'QA engineer', qa.id, mia.id);
  const omar = hire('Omar', 'Backend engineer', qa.id); // not Mia's report, other department: she may not delegate to him
  const members = [mia, ivan, vera, omar].map((e) => ({ employeeId: e.id, role: 'member' }));
  const p = t.ctx.projects.create({ name: 'Task summary', kind: 'code', members });
  await t.ctx.git.connect(p.id, makeRepo());
  return { mia, ivan, vera, omar, p, eng };
}
const plan = (body: object) => t.inject('POST', '/api/objectives/plan', body);

describe('GET /api/bootstrap capabilities', () => {
  it('says what this build supports; overnight execution is not offered', async () => {
    t = await fast();
    const b = (await t.inject('GET', '/api/bootstrap')).json();
    // this test company runs commands on the host (an older-test option), so isolation is false; p0-isolation covers true
    expect(b.capabilities).toEqual({ p0: true, taskEvidence: true, taskNudge: true, objectivePlan: true, objectiveProposals: true, overnight: true, cliConnector: false, isolation: false });
  });
});

describe('POST /api/objectives/plan', () => {
  it('drafts a verified pipeline: the manager specifies, a report implements, a different person reviews; nothing is written', async () => {
    const c = await company();
    const before = counts(t.ctx);
    const r = await plan({ objective: 'Build summarizeTasks(tasks) that counts tasks by status.', projectId: c.p.id, managerId: c.mia.id });
    expect(r.statusCode, r.body).toBe(200);
    const d = r.json();
    expect(counts(t.ctx)).toEqual(before);
    expect(d.name).toMatch(/summarizeTasks/);
    expect(d.definition).toMatchObject({
      mode: 'pipeline', projectId: c.p.id, completion: 'all_tasks_done',
      roles: [{ key: 'spec', employeeId: c.mia.id }, { key: 'impl', employeeId: c.ivan.id }, { key: 'review', employeeId: c.vera.id }],
    });
    expect(d.definition.steps.map((s: { key: string; requiredEvidence: string[]; dependsOn?: string[] }) => [s.key, s.requiredEvidence, s.dependsOn ?? []]))
      .toEqual([['spec', ['file_change'], []], ['impl', ['file_change', 'test_result'], ['spec']], ['review', ['test_result'], ['impl']]]);
    expect(d.warnings.join(' ')).toMatch(/Omar.*not.*report.*department/i);
    expect(d.staffing).toEqual([]);
    // the draft is valid as it is: the CEO submits it unchanged
    const w = await t.inject('POST', '/api/workflows', { name: d.name, definition: d.definition });
    expect(w.statusCode, w.body).toBe(201);
    expect(w.json().error).toBeUndefined();
  });

  it('a project without a separate reviewer: the manager reviews, with a warning and a staffing suggestion', async () => {
    t = await fast();
    const dep = t.ctx.org.createDepartment({ name: 'Engineering' });
    const mia = createEmployee(t.ctx.db, { name: 'Mia', role: 'Manager', provider: 'mock', departmentId: dep.id } as never);
    const ivan = createEmployee(t.ctx.db, { name: 'Ivan', role: 'Software engineer', provider: 'mock', departmentId: dep.id } as never);
    const p = t.ctx.projects.create({ name: 'P', kind: 'code', members: [mia, ivan].map((e) => ({ employeeId: e.id, role: 'member' })) });
    await t.ctx.git.connect(p.id, makeRepo());
    const d = (await plan({ objective: 'Add a CSV export.', projectId: p.id, managerId: mia.id })).json();
    expect(d.definition.roles).toEqual([{ key: 'spec', employeeId: mia.id }, { key: 'impl', employeeId: ivan.id }, { key: 'review', employeeId: mia.id }]);
    expect(d.warnings.join(' ')).toMatch(/Mia reviews/);
    expect(d.staffing).toEqual([{ templateId: 'qa_engineer', role: 'QA Engineer', reason: expect.stringMatching(/independent review/i) }]);
  });

  it('rejects what it cannot plan honestly', async () => {
    const c = await company();
    const msg = async (body: object, code: number) => { const r = await plan(body); expect(r.statusCode, r.body).toBe(code); return r.json().error.message as string; };
    await msg({ objective: '', projectId: c.p.id, managerId: c.mia.id }, 400);
    await msg({ objective: 'x', projectId: c.p.id, managerId: c.mia.id, extra: 1 }, 400);
    await msg({ objective: 'x', projectId: 'prj_nope', managerId: c.mia.id }, 404);
    await msg({ objective: 'x', projectId: c.p.id, managerId: 'emp_nope' }, 404);
    const outsider = createEmployee(t.ctx.db, { name: 'Zed', role: 'r', provider: 'mock' } as never);
    expect(await msg({ objective: 'x', projectId: c.p.id, managerId: outsider.id }, 403)).toMatch(/not a member/i);
    t.ctx.db.raw.prepare("UPDATE employees SET status = 'paused' WHERE id = ?").run(c.mia.id);
    expect(await msg({ objective: 'x', projectId: c.p.id, managerId: c.mia.id }, 409)).toMatch(/paused/i);
    const general = t.ctx.projects.create({ name: 'G', members: [{ employeeId: c.ivan.id, role: 'member' }] });
    expect(await msg({ objective: 'x', projectId: general.id, managerId: c.ivan.id }, 409)).toMatch(/connected code project/i);
    // nobody the manager may delegate to, and nobody else: no independent review is possible
    t.ctx.db.raw.prepare("UPDATE employees SET status = 'active' WHERE id = ?").run(c.mia.id);
    const solo = t.ctx.projects.create({ name: 'Solo', kind: 'code', members: [{ employeeId: c.omar.id, role: 'member' }] });
    await t.ctx.git.connect(solo.id, makeRepo());
    expect(await msg({ objective: 'x', projectId: solo.id, managerId: c.omar.id }, 409)).toMatch(/independent review/i);
  });
});
