import { afterEach, describe, expect, it } from 'vitest';
import { createDepartment, createEmployee } from '../../src/org/repo';
import { buildContext } from '../../src/knowledge/context';
import { createKnowledge, searchKnowledge } from '../../src/knowledge/repo';
import { makeTestApp } from '../helpers/testApp';
import { toolKit } from '../tools/setup';

let t: Awaited<ReturnType<typeof makeTestApp>>;
afterEach(async () => { await t?.close(); t = undefined as any; });

async function setup() {
  t = await makeTestApp({ orchestrator: { backoffMs: [10, 20] } });
  const k = toolKit(t);
  const dep = createDepartment(t.ctx.db, { name: 'Ops' });
  const other = createDepartment(t.ctx.db, { name: 'Sales' });
  const a = k.hire('Ada', { departmentId: dep.id });
  const b = k.hire('Ben', { departmentId: dep.id });
  const c = k.hire('Cy', { departmentId: other.id });
  return { k, dep, other, a, b, c };
}
const add = (over: Record<string, unknown>) =>
  createKnowledge(t.ctx.db, { scope: 'company', scopeId: null, kind: 'doc', title: 'T', body: 'B', createdBy: 'ceo', ...over } as any);
const createProject = (db: any, i: { name: string }) => {
  const id = `prj_${i.name}`;
  db.raw.prepare("INSERT INTO projects (id, name, created_at) VALUES (?, ?, ?)").run(id, i.name, new Date().toISOString());
  return { id };
};
const titles = (xs: { title: string }[]) => xs.map((x) => x.title).sort();

describe('knowledge visibility', () => {
  it('private memory of A is invisible to B, in search and in the tool', async () => {
    const { k, a, b } = await setup();
    expect((await k.call(a, 'remember', { title: 'Zebra habit', body: 'Ada always files the zebra report on Mondays.' })).ok).toBe(true);
    expect(titles(searchKnowledge(t.ctx.db, 'zebra', a))).toEqual(['Zebra habit']);
    expect(searchKnowledge(t.ctx.db, 'zebra', b)).toEqual([]);
    expect((await k.call(b, 'query_knowledge', { query: 'zebra' })).content).toMatch(/Nothing found/);
    expect((await k.call(a, 'query_knowledge', { query: 'zebra' })).content).toMatch(/Zebra habit/);
    expect(titles(searchKnowledge(t.ctx.db, 'zebra', 'ceo'))).toEqual(['Zebra habit']);
  });

  it('shows company, own department, member projects and nothing else; CEO sees all', async () => {
    const { dep, other, a, c } = await setup();
    const p1 = createProject(t.ctx.db, { name: 'Alpha' });
    const p2 = createProject(t.ctx.db, { name: 'Beta' });
    t.ctx.db.raw.prepare("INSERT INTO project_members (project_id, employee_id, role) VALUES (?, ?, 'member')").run(p1.id, a.id);
    add({ title: 'wombat company' });
    add({ title: 'wombat ops', scope: 'department', scopeId: dep.id });
    add({ title: 'wombat sales', scope: 'department', scopeId: other.id });
    add({ title: 'wombat alpha', scope: 'project', scopeId: p1.id });
    add({ title: 'wombat beta', scope: 'project', scopeId: p2.id });
    expect(titles(searchKnowledge(t.ctx.db, 'wombat', a))).toEqual(['wombat alpha', 'wombat company', 'wombat ops']);
    expect(titles(searchKnowledge(t.ctx.db, 'wombat', c))).toEqual(['wombat company', 'wombat sales']);
    expect(searchKnowledge(t.ctx.db, 'wombat', 'ceo', { limit: 20 })).toHaveLength(5);
  });

  it('special characters in a query are safe', async () => {
    const { a } = await setup();
    add({ title: 'Release notes', body: 'ship the beta' });
    for (const q of ['"', 'NEAR(', 'a AND OR', '*', 'beta" OR "x', '(((', 'title:', '-beta', "it's"]) {
      expect(() => searchKnowledge(t.ctx.db, q, a)).not.toThrow();
    }
    expect(searchKnowledge(t.ctx.db, 'beta"', a)).toHaveLength(1);
  });
});

describe('context', () => {
  it('uses only the top 3 hits and caps at 4000 chars', async () => {
    const { a } = await setup();
    for (let i = 0; i < 6; i++) add({ title: `Pricing rule ${i}`, body: `pricing ${'x'.repeat(3000)}` });
    const ctxText = buildContext(t.ctx, a, { input: 'Please review the pricing', refType: null, refId: null } as any);
    expect(ctxText.length).toBeLessThanOrEqual(4000);
    expect((ctxText.match(/Pricing rule \d/g) ?? []).length).toBeLessThanOrEqual(3);
    expect(ctxText).toMatch(/Pricing rule/);
  });

  it('is empty when nothing matches', async () => {
    const { a } = await setup();
    expect(buildContext(t.ctx, a, { input: 'hello there', refType: null, refId: null } as any)).toBe('');
  });
});

describe('tools', () => {
  it('remember caps body, and refuses the 201st entry without deleting', async () => {
    const { k, a } = await setup();
    expect((await k.call(a, 'remember', { title: 'big', body: 'x'.repeat(4001) })).ok).toBe(false);
    for (let i = 0; i < 200; i++) createKnowledge(t.ctx.db, { scope: 'employee', scopeId: a.id, kind: 'memory', title: `m${i}`, body: 'b', createdBy: a.id });
    const out = await k.call(a, 'remember', { title: 'one more', body: 'x' });
    expect(out.ok).toBe(false);
    expect(out.content).toMatch(/200/);
    expect(out.content).toMatch(/m0/);
    expect((t.ctx.db.raw.prepare("SELECT COUNT(*) n FROM knowledge WHERE kind='memory' AND deleted_at IS NULL").get() as any).n).toBe(200);
  });

  it('publish_decision writes a decision for the department and keeps its message', async () => {
    const { k, a, b, dep } = await setup();
    const out = await k.call(a, 'publish_decision', { scope: 'department', body: 'We freeze deploys on Fridays.' });
    expect(out.ok).toBe(true);
    const hits = searchKnowledge(t.ctx.db, 'freeze deploys', b);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ kind: 'decision', scope: 'department', scopeId: dep.id, createdBy: a.id });
  });

  it('publish_decision with scope company saves at company scope even while working on a project task', async () => {
    const { k, a, c } = await setup();
    const p = createProject(t.ctx.db, { name: 'Gamma' });
    const task = (await t.inject('POST', '/api/tasks', { title: 'Plan', projectId: p.id })).json();
    const session = t.ctx.orchestrator.startSession(a.id);
    t.ctx.db.raw.prepare("INSERT INTO activations (id, employee_id, session_id, reason, input, ref_type, ref_id, status, created_at) VALUES ('act_x', ?, ?, 'task', 'x', 'task', ?, 'running', ?)")
      .run(a.id, session.id, task.id, new Date().toISOString());
    const out = await t.ctx.orchestrator.toolHost.execute(a, session, { id: 'c1', name: 'publish_decision', args: { scope: 'company', body: 'All hands on Thursdays.' } }, new AbortController().signal);
    expect(out.ok).toBe(true);
    const hits = searchKnowledge(t.ctx.db, 'hands Thursdays', c);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ scope: 'company', scopeId: null, sourceRef: `task:${task.id}` });
    const dept = await k.call(a, 'publish_decision', { scope: 'department', body: 'Ops standup moves.' });
    expect(dept.ok).toBe(true);
  });
});

describe('meeting summaries', () => {
  it('are saved as company knowledge and searchable by everyone', async () => {
    const { c } = await setup();
    t.ctx.meetings.engine.onMeetingSummarized({
      id: 'mtg_x', title: 'Lisbon office', chairId: c.id,
      summary: { summary: 'Open the office in March.', decisions: ['March'], disagreements: [], actionItems: [{ title: 'Hiring plan', ownerName: 'Ben' }] },
    } as any);
    const hits = searchKnowledge(t.ctx.db, 'Lisbon', c);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ kind: 'meeting_summary', scope: 'company', sourceRef: 'meeting:mtg_x' });
    expect(hits[0]!.body).toMatch(/Hiring plan/);
  });
});

describe('REST', () => {
  it('versions: an edit bumps version and keeps the previous text', async () => {
    await setup();
    const made = await t.inject('POST', '/api/knowledge', { scope: 'company', kind: 'policy', title: 'Refunds', body: 'Refund within 14 days.' });
    expect(made.statusCode).toBe(201);
    const id = made.json().id;
    const patched = await t.inject('PATCH', `/api/knowledge/${id}`, { body: 'Refund within 30 days.' });
    expect(patched.json()).toMatchObject({ version: 2, body: 'Refund within 30 days.' });
    const versions = (await t.inject('GET', `/api/knowledge/${id}/versions`)).json();
    expect(versions).toHaveLength(1);
    expect(versions[0]).toMatchObject({ version: 1, body: 'Refund within 14 days.' });
    // FTS follows the edit
    expect((await t.inject('GET', '/api/knowledge?q=30')).json()).toHaveLength(1);
    expect((await t.inject('GET', '/api/knowledge?q=14')).json()).toHaveLength(0);
  });

  it('filters, soft delete, and refuses to write someone else\'s memory', async () => {
    const { a } = await setup();
    const id = (await t.inject('POST', '/api/knowledge', { scope: 'company', kind: 'doc', title: 'Handbook', body: 'Welcome.' })).json().id;
    createKnowledge(t.ctx.db, { scope: 'employee', scopeId: a.id, kind: 'memory', title: 'Mine', body: 'secret habit', createdBy: a.id });
    expect((await t.inject('GET', `/api/knowledge?scope=employee&employeeId=${a.id}`)).json().map((x: any) => x.title)).toEqual(['Mine']);
    expect((await t.inject('GET', '/api/knowledge?kind=doc')).json()).toHaveLength(1);
    expect((await t.inject('POST', '/api/knowledge', { scope: 'employee', scopeId: a.id, kind: 'memory', title: 'x', body: 'y' })).statusCode).toBe(400);
    expect((await t.inject('DELETE', `/api/knowledge/${id}`)).statusCode).toBe(204);
    expect((await t.inject('GET', '/api/knowledge?kind=doc')).json()).toHaveLength(0);
    expect((await t.inject('GET', `/api/knowledge/${id}/versions`)).statusCode).toBe(200);
  });
});

describe('prompt', () => {
  it('puts matching knowledge in the system prompt, only for those who may see it', async () => {
    const { a, c, dep } = await setup();
    add({ title: 'Ops runbook', body: 'Restart the flux capacitor nightly.', scope: 'department', scopeId: dep.id });
    const act = { input: 'How do we handle the flux capacitor?', refType: null, refId: null } as any;
    const { buildSystemPrompt } = await import('../../src/orchestrator/prompt');
    expect(buildSystemPrompt(t.ctx, a, act)).toMatch(/Ops runbook/);
    expect(buildSystemPrompt(t.ctx, c, act)).not.toMatch(/Ops runbook/);
  });
});
