import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { fast, type T } from '../tools/setup';
import { cleanupRepos, g, kit, makeRepo } from '../git/helpers';

/**
 * P1 / 2: verification outside workflows. POST /api/tasks takes requiredEvidence; GET /api/tasks/:id says whether the
 * work is verified, from the server's own records (commit, latest passing run, merge), never from a claim. A task that
 * requires evidence in a code project cannot be completed unverified, by any route.
 */
let t: T;
afterEach(async () => { await t?.close(); t = undefined as any; });
afterAll(cleanupRepos);

const PASS = 'process.exit(0);\n';
const FAIL = 'process.exit(1);\n';
type V = { status: string; requiredEvidence: string[]; reasons: string[]; commitSha: string | null; testRunId: string | null };

async function setup(requiredEvidence?: string[]) {
  t = await fast({ commandAllowlist: ['node', 'git'] });
  const k = kit(t);
  const a = k.coder('Ada');
  const repo = makeRepo({ 'test.js': PASS });
  const p = await k.project(repo, [a]);
  await t.inject('PATCH', `/api/projects/${p.id}`, { testCommand: 'node test.js' });
  await t.ctx.git.ensureWorktree(p.id, a.id);
  const res = await t.inject('POST', '/api/tasks', { title: 'Build it', projectId: p.id, assigneeId: a.id, ...(requiredEvidence ? { requiredEvidence } : {}) });
  expect(res.statusCode, res.body).toBe(201);
  const task = res.json() as { id: string };
  const call = (name: string, args: unknown) => k.callIn(a, task.id, name, args);
  const verification = async () => (await t.inject('GET', `/api/tasks/${task.id}`)).json().verification as V;
  const deliver = async () => {
    await call('write_file', { path: 'app.js', content: 'export const v = 1;\n' });
    expect((await call('commit_work', { message: 'app' })).ok).toBe(true);
    expect((await call('run_tests', {})).ok).toBe(true);
  };
  return { k, a, p, repo, task, call, verification, deliver };
}

describe('P1-2: POST /api/tasks requiredEvidence', () => {
  it('accepts the existing kinds, rejects others; legacy tasks without it are unverified, never verified', async () => {
    const s = await setup();
    expect(await s.verification()).toEqual({
      status: 'unverified', requiredEvidence: [], reasons: [expect.stringMatching(/no evidence is required/i)], commitSha: null, testRunId: null,
    });
    expect((await t.inject('POST', '/api/tasks', { title: 'x', requiredEvidence: ['vibes'] })).statusCode).toBe(400);
    const memo = (await t.inject('POST', '/api/tasks', { title: 'memo', requiredEvidence: ['artifact'] })).json();
    const v = (await t.inject('GET', `/api/tasks/${memo.id}`)).json().verification as V;
    expect(v.status).toBe('unverified');
    expect(v.reasons.join(' ')).toMatch(/not in a connected code project/i);
  });
});

describe('P1-2: the engineering path (file_change + test_result)', () => {
  it('verified only with a real commit and a passing run of that commit; then report and approval succeed', async () => {
    const s = await setup(['file_change', 'test_result']);
    expect((await s.verification()).status).toBe('unverified');
    await s.deliver();
    const v = await s.verification();
    expect(v).toMatchObject({ status: 'verified', requiredEvidence: ['file_change', 'test_result'], reasons: [] });
    expect(v.commitSha).toMatch(/^[0-9a-f]{40}$/);
    expect(v.testRunId).toMatch(/^trn_/);
    expect((await s.call('report_completion', { taskId: s.task.id, summary: 'done' })).ok).toBe(true);
    const m = (await t.inject('POST', `/api/projects/${s.p.id}/worktrees/${s.a.id}/merge-request`, { taskId: s.task.id })).json();
    expect((await t.inject('POST', `/api/approvals/${m.id}`, { decision: 'approve' })).json().merge.ok).toBe(true);
    expect((await s.verification()).status).toBe('verified');
    expect((await t.inject('POST', `/api/tasks/${s.task.id}/approve`, {})).statusCode).toBe(200);
    expect(g(s.repo, 'show', 'main:app.js')).toBe('export const v = 1;');
  });

  it('a false claim is refused and the reasons say what is missing', async () => {
    const s = await setup(['file_change', 'test_result']);
    const r = await s.call('report_completion', { taskId: s.task.id, summary: 'All done, tests pass', evidence: [{ kind: 'file_change', summary: 'wrote app.js' }, { kind: 'test_result', summary: 'all green' }] });
    expect(r.ok).toBe(false);
    const v = await s.verification();
    expect(v.status).toBe('unverified');
    expect(v.reasons.join(' ')).toMatch(/commit_work/);
    expect(v.reasons.join(' ')).toMatch(/never run/i);
  });

  it('a failed latest run makes it failed; a commit after the passing run makes it unverified', async () => {
    const s = await setup(['file_change', 'test_result']);
    await s.deliver();
    await s.call('write_file', { path: 'test.js', content: FAIL });
    await s.call('commit_work', { message: 'break' });
    expect((await s.call('run_tests', {})).ok).toBe(false);
    expect((await s.verification()).status).toBe('failed');
    await s.call('write_file', { path: 'test.js', content: PASS });
    await s.call('commit_work', { message: 'fix' });
    expect((await s.call('run_tests', {})).ok).toBe(true);
    await s.call('write_file', { path: 'more.js', content: 'x\n' });
    await s.call('commit_work', { message: 'after the tests' });
    const v = await s.verification();
    expect(v.status).toBe('unverified');
    expect(v.reasons.join(' ')).toMatch(/did not test the last commit/i);
  });

  it('rechecked at approval and on the status route: work changed after the report is not approved', async () => {
    const s = await setup(['file_change', 'test_result']);
    await s.deliver();
    expect((await s.call('report_completion', { taskId: s.task.id, summary: 'done' })).ok).toBe(true);
    await s.call('write_file', { path: 'late.js', content: 'x\n' });
    await s.call('commit_work', { message: 'late change' });
    const approve = await t.inject('POST', `/api/tasks/${s.task.id}/approve`, {});
    expect(approve.statusCode).toBe(409);
    expect(approve.json().error.message).toMatch(/not verified/i);
    expect((await t.inject('POST', `/api/tasks/${s.task.id}/status`, { status: 'completed' })).statusCode).toBe(409);
    expect((await t.inject('GET', `/api/tasks/${s.task.id}`)).json().task.status).toBe('awaiting_approval');
  });

  it('rechecked at review: a reviewer cannot pass unverified work', async () => {
    const s = await setup(['file_change', 'test_result']);
    const r = s.k.coder('Rex');
    await t.inject('PATCH', `/api/tasks/${s.task.id}`, { reviewerId: r.id });
    await s.deliver();
    expect((await s.call('report_completion', { taskId: s.task.id, summary: 'done' })).ok).toBe(true);
    await s.call('write_file', { path: 'late.js', content: 'x\n' });
    await s.call('commit_work', { message: 'late change' });
    const o = await s.k.callIn(r, s.task.id, 'review_task', { taskId: s.task.id, verdict: 'approve', note: 'lgtm' });
    expect(o.ok).toBe(false);
    expect(o.content).toMatch(/not verified/i);
  });

  it('a refused merge is never a verified delivery', async () => {
    const s = await setup(['file_change', 'test_result']);
    // the person changes the same file on main: the employee's branch now conflicts
    writeFileSync(join(s.repo, 'app.js'), 'export const v = 2;\n');
    g(s.repo, 'add', '-A'); g(s.repo, 'commit', '-q', '-m', 'human change');
    await s.deliver();
    expect((await s.call('report_completion', { taskId: s.task.id, summary: 'done' })).ok).toBe(true);
    const m = (await t.inject('POST', `/api/projects/${s.p.id}/worktrees/${s.a.id}/merge-request`, { taskId: s.task.id })).json();
    const merged = (await t.inject('POST', `/api/approvals/${m.id}`, { decision: 'approve' })).json();
    expect(merged.merge.ok).toBe(false);
    const v = await s.verification();
    expect(v.status).toBe('failed');
    expect(v.reasons.join(' ')).toMatch(/merge was refused|conflict/i);
    expect((await t.inject('POST', `/api/tasks/${s.task.id}/approve`, {})).statusCode).toBe(409);
  });
});
