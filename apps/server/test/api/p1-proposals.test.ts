import { afterAll, afterEach, describe, expect, it } from 'vitest';
import type { AppContext } from '../../src/context';
import { createEmployee } from '../../src/org/repo';
import { fast, type T } from '../tools/setup';
import { cleanupRepos, makeRepo } from '../git/helpers';

/**
 * P1 items 11–14 and 21 (MOCK model): the Chief of Staff turns a natural-language objective into a multi-project
 * proposal; the server checks it; the CEO edits, cancels or dispatches it exactly once. The model is scripted here; the
 * live version runs with the installed local model (p1-proposals.live.test.ts).
 */
let t: T;
afterEach(async () => { await t?.close(); t = undefined as any; });
afterAll(cleanupRepos);

const counts = (ctx: AppContext) => Object.fromEntries(['workflow_runs', 'tasks', 'activations'].map((tb) => [tb, (ctx.db.raw.prepare(`SELECT COUNT(*) AS n FROM ${tb}`).get() as { n: number }).n]));

async function company() {
  t = await fast();
  const eng = t.ctx.org.createDepartment({ name: 'Engineering' });
  const docs = t.ctx.org.createDepartment({ name: 'Docs' });
  const hire = (name: string, role: string, departmentId: string, managerId?: string) =>
    createEmployee(t.ctx.db, { name, role, title: role, provider: 'mock', departmentId, autonomy: 'manual', ...(managerId ? { managerId } : {}) } as never);
  const cos = hire('Cora', 'Chief of Staff', eng.id);
  const mia = hire('Mia', 'Engineering manager', eng.id);
  const ivan = hire('Ivan', 'Software engineer', eng.id, mia.id);
  const vera = hire('Vera', 'QA engineer', eng.id, mia.id);
  const dan = hire('Dan', 'Docs lead', docs.id);
  const wes = hire('Wes', 'Technical writer', docs.id, dan.id);
  const pa = t.ctx.projects.create({ name: 'CSV export', kind: 'code', members: [mia, ivan, vera].map((e) => ({ employeeId: e.id, role: 'member' })) });
  await t.ctx.git.connect(pa.id, makeRepo());
  const pb = t.ctx.projects.create({ name: 'User guide', members: [dan, wes].map((e) => ({ employeeId: e.id, role: 'member' })) });
  return { cos, mia, ivan, vera, dan, wes, pa, pb };
}
type C = Awaited<ReturnType<typeof company>>;
const good = (c: C) => ({
  summary: 'Build the exporter, then document it.',
  projects: [
    { projectId: c.pa.id, manager: 'Mia', reviewer: 'Vera', steps: [
      { key: 'spec', title: 'Specify', owner: 'Mia', instruction: 'Write SPEC.md.', requiredEvidence: ['file_change'], acceptanceCriteria: ['SPEC.md lists the quoting rules'] },
      { key: 'build', title: 'Implement toCsv', owner: 'Ivan', instruction: 'Implement and test.', dependsOn: ['spec'], requiredEvidence: ['file_change', 'test_result'], acceptanceCriteria: ['tests pass'] },
    ] },
    { projectId: c.pb.id, manager: 'Dan', reviewer: 'Dan', steps: [
      { key: 'guide', title: 'Write the user guide', owner: 'Wes', instruction: 'Explain how to export CSV.', acceptanceCriteria: ['covers quoting'] },
    ] },
  ],
  staffingGaps: [{ role: 'Security Engineer', skill: 'input validation review', reason: 'CSV injection should be checked.' }],
});
const propose = async (c: C, answer: unknown) => {
  t.mock.script(c.cos.id, [{ text: typeof answer === 'string' ? answer : JSON.stringify(answer) }]);
  return t.inject('POST', '/api/objectives/propose', { objective: 'Ship a CSV export with a user guide.' });
};

describe('P1 items 11–14: Chief of Staff proposals', () => {
  it('a model proposal across two projects is checked, stored as a draft, and changes nothing else', async () => {
    const c = await company();
    const before = counts(t.ctx);
    const r = await propose(c, good(c));
    expect(r.statusCode, r.body).toBe(201);
    const p = r.json();
    expect(p).toMatchObject({ status: 'draft', source: 'model', model: 'mock:qwen2.5:7b', errors: [] });
    expect(p.proposal.projects.map((x: { projectId: string }) => x.projectId)).toEqual([c.pa.id, c.pb.id]);
    expect(p.proposal.projects[0].steps[1]).toMatchObject({ ownerId: c.ivan.id, dependsOn: ['spec'], requiredEvidence: ['file_change', 'test_result'] });
    // item 21: gaps grounded in this company: the model's gap gets a hire template; a project without a tester is named
    expect(p.proposal.staffingGaps).toEqual(expect.arrayContaining([
      expect.objectContaining({ role: 'Security Engineer', templateId: 'security_engineer' }),
      expect.objectContaining({ templateId: 'qa_engineer', reason: expect.stringMatching(/User guide/) }),
    ]));
    expect(counts(t.ctx)).toEqual(before); // a draft dispatches nothing
  });

  it('the server rejects what breaks the rules: non-members, unauthorized assignment, reviewer owning work, unknown steps, cycles', async () => {
    const c = await company();
    const p = (await propose(c, good(c))).json();
    const bad = good(c);
    bad.projects[0]!.steps.push({ key: 'sneak', title: 'Docs', owner: 'Wes', instruction: 'x' } as never); // not a member
    bad.projects[0]!.steps.push({ key: 'self', title: 'Test', owner: 'Vera', instruction: 'x' } as never); // the reviewer
    (bad.projects[0]!.steps[0] as { dependsOn?: string[] }).dependsOn = ['build']; // cycle spec → build → spec
    bad.projects[0]!.steps.push({ key: 'lost', title: 'x', owner: 'Ivan', instruction: 'x', dependsOn: ['nope'] } as never);
    bad.projects[1]!.steps.push({ key: 'grab', title: 'x', owner: 'Mia', instruction: 'x' } as never); // Dan cannot assign Mia
    const e = (await t.inject('PUT', `/api/objectives/proposals/${p.id}`, { proposal: bad })).json();
    expect(e.source).toBe('edited');
    const all = e.errors.join(' ');
    expect(all).toMatch(/Wes .* is not a member/);
    expect(all).toMatch(/Vera reviews the project, so cannot own step "self"/);
    expect(all).toMatch(/cycle/);
    expect(all).toMatch(/unknown step "nope"/);
    expect(all).toMatch(/Dan may not assign step "grab" to Mia/);
    expect((await t.inject('POST', `/api/objectives/proposals/${p.id}/dispatch`, {})).statusCode).toBe(400);
  });

  it('an answer that is not the JSON asked for gives the deterministic draft, clearly labelled as a fallback', async () => {
    const c = await company();
    const p = (await propose(c, 'Sure! Here is my plan: first we...')).json();
    expect(p.source).toBe('fallback');
    expect(p.proposal.summary).toMatch(/^FALLBACK \(deterministic draft, not written by a model\)/);
    expect(p.errors).toEqual([]);
  });

  it('edit, cancel; a cancelled proposal cannot be dispatched', async () => {
    const c = await company();
    const p = (await propose(c, good(c))).json();
    const g = good(c); g.projects[0]!.steps[1]!.title = 'Implement toCsv with quoting';
    expect((await t.inject('PUT', `/api/objectives/proposals/${p.id}`, { proposal: g })).json().proposal.projects[0].steps[1].title).toBe('Implement toCsv with quoting');
    expect((await t.inject('POST', `/api/objectives/proposals/${p.id}/cancel`, {})).json().status).toBe('cancelled');
    expect((await t.inject('POST', `/api/objectives/proposals/${p.id}/dispatch`, {})).statusCode).toBe(409);
    expect((await t.inject('PUT', `/api/objectives/proposals/${p.id}`, { proposal: g })).statusCode).toBe(409);
  });

  it('dispatch creates one run per project exactly once, with an independent review step and the step budgets', async () => {
    const c = await company();
    const g = good(c); (g.projects[0]!.steps[1] as { budgetUsd?: number }).budgetUsd = 2;
    const p = (await propose(c, g)).json();
    const [d1, d2] = await Promise.all([
      t.inject('POST', `/api/objectives/proposals/${p.id}/dispatch`, {}), t.inject('POST', `/api/objectives/proposals/${p.id}/dispatch`, {}),
    ]);
    expect(d1.json().runs).toEqual(d2.json().runs);
    expect(d1.json().runs).toHaveLength(2);
    expect((t.ctx.db.raw.prepare('SELECT COUNT(*) AS n FROM workflow_runs').get() as { n: number }).n).toBe(2);
    const run = (await t.inject('GET', `/api/workflow-runs/${d1.json().runs[0].runId}`)).json();
    const review = run.tasks.find((x: { title: string }) => /Independent review/.test(x.title));
    expect(review.assigneeId).toBe(c.vera.id);
    expect(t.ctx.tasks.get(run.state.taskIds.build).budgetUsd).toBe(2);
    expect((await t.inject('POST', `/api/objectives/proposals/${p.id}/dispatch`, {})).json().runs).toEqual(d1.json().runs); // again: same runs
  });

  it('without a Chief of Staff the CEO is told to hire one', async () => {
    t = await fast();
    const r = await t.inject('POST', '/api/objectives/propose', { objective: 'anything' });
    expect(r.statusCode).toBe(409);
    expect(r.json().error.message).toMatch(/Hire one \(template "Chief of Staff"\)/);
  });
});

describe('P1 item 11: review steps the model writes for the reviewer', () => {
  it('are folded into the independent review; other work owned by the reviewer still fails', async () => {
    const c = await company();
    const g = good(c);
    g.projects[0]!.steps.push({ key: 'qa', title: 'QA testing', owner: 'Vera', instruction: 'Test it.', dependsOn: ['build'] } as never);
    const p = (await propose(c, g)).json();
    expect(p.source).toBe('model');
    expect(p.errors).toEqual([]);
    expect(p.proposal.projects[0].steps.map((s: { key: string }) => s.key)).toEqual(['spec', 'build']);
    expect(p.proposal.summary).toMatch(/folded into the independent review/);
    const h = good(c);
    h.projects[1]!.reviewer = 'Wes'; // Wes writes the guide and would review it
    t.mock.script(c.cos.id, [{ text: JSON.stringify(h) }]); t.mock.script(c.cos.id, [{ text: JSON.stringify(h) }]); // the correction repeats the mistake
    expect((await t.inject('POST', '/api/objectives/propose', { objective: 'Ship a CSV export with a user guide.' })).json().source).toBe('fallback');
  });
});

describe('P1 item 11: one correction round', () => {
  it('the model sees the server\'s errors once and its corrected plan is used, labelled as corrected', async () => {
    const c = await company();
    const h = good(c); h.projects[1]!.reviewer = 'Wes';
    t.mock.script(c.cos.id, [{ text: JSON.stringify(h) }]); t.mock.script(c.cos.id, [{ text: JSON.stringify(good(c)) }]); // one turn each
    const p = (await t.inject('POST', '/api/objectives/propose', { objective: 'Ship a CSV export with a user guide.' })).json();
    expect(p).toMatchObject({ source: 'model', errors: [] });
    expect(p.proposal.summary).toMatch(/Corrected once after the server's checks: .*Wes reviews the project/);
    expect(p.proposal.projects[1].reviewerId).toBe(c.dan.id);
  });
});

describe('P1 item 21: skill recommendations grounded in the library and the staff', () => {
  it('a gap an existing skill covers names that skill; nothing is assigned or switched on', async () => {
    const c = await company();
    const { createSkill, assignedSkills } = await import('../../src/skills/repo');
    const sk = createSkill(t.ctx.db, { name: 'CSV injection review', description: 'Check exported cells for formula injection.', instructions: 'Look for = + - @ at cell start.', source: 'created' });
    const g = good(c);
    g.staffingGaps = [{ role: 'Security Engineer', skill: 'CSV injection', reason: 'Exports could carry formulas.' }];
    const p = (await propose(c, g)).json();
    const gap = p.proposal.staffingGaps.find((x: { role: string }) => x.role === 'Security Engineer');
    expect(gap).toMatchObject({ templateId: 'security_engineer', skillId: sk.id, skillName: 'CSV injection review' });
    expect(gap.reason).toMatch(/already in the skill library/);
    // found in the browser: each save added the sentence again
    const saved = (await t.inject('PUT', `/api/objectives/proposals/${p.id}`, { proposal: p.proposal })).json();
    const again = (await t.inject('PUT', `/api/objectives/proposals/${p.id}`, { proposal: saved.proposal })).json();
    expect(again.proposal.staffingGaps.find((x: { role: string }) => x.role === 'Security Engineer').reason.match(/already in the skill library/g)).toHaveLength(1);
    expect(assignedSkills(t.ctx.db, 'employee', c.vera.id)).toEqual([]);
    expect((await import('../../src/skills/repo')).getSkill(t.ctx.db, sk.id)!.enabled).toBe(sk.enabled);
  });
});
