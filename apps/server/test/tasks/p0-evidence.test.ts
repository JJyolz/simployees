import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { fast, type T } from '../tools/setup';
import { cleanupRepos, kit, makeRepo } from '../git/helpers';

/**
 * P0 / E: an engineering task is reported complete only with server-recorded proof that fits the work: a passing test
 * run of this task's project, in the assignee's worktree, newer than the last change; and a server-made commit for a
 * "file_change". A claim alone never counts. Tasks outside a code project keep their rules.
 */
let t: T;
afterEach(async () => { await t?.close(); t = undefined as any; });
afterAll(cleanupRepos);

const PASS = 'process.exit(0);\n';
const FAIL = 'process.exit(1);\n';

async function setup(requiredEvidence: ('file_change' | 'test_result' | 'artifact')[]) {
  t = await fast({ commandAllowlist: ['node', 'git'] });
  const k = kit(t);
  const a = k.coder('Ada');
  const p = await k.project(makeRepo({ 'test.js': PASS }), [a]);
  expect((await t.inject('PATCH', `/api/projects/${p.id}`, { testCommand: 'node test.js' })).statusCode).toBe(200);
  await t.ctx.git.ensureWorktree(p.id, a.id);
  const task = t.ctx.tasks.create({ title: 'Build it', projectId: p.id, assigneeId: a.id, requiredEvidence }, 'ceo');
  const call = (name: string, args: unknown) => k.callIn(a, task.id, name, args);
  const report = (evidence: { kind: string; summary: string }[] = []) =>
    call('report_completion', { taskId: task.id, summary: 'Done.', evidence });
  return { a, p, task, call, report };
}

describe('P0-E: verified delivery for engineering tasks', () => {
  it('a failed test run does not count as test evidence', async () => {
    const s = await setup(['test_result']);
    await s.call('write_file', { path: 'test.js', content: FAIL });
    await s.call('commit_work', { message: 'break' });
    expect((await s.call('run_tests', {})).ok).toBe(false);
    const r = await s.report();
    expect(r.ok).toBe(false);
    expect(r.content).toMatch(/passing test run/i);
  });

  it('a passing run older than the last commit, or than a later edit, is stale', async () => {
    const s = await setup(['test_result']);
    expect((await s.call('run_tests', {})).ok).toBe(true);
    await s.call('write_file', { path: 'feature.js', content: 'x\n' });
    await s.call('commit_work', { message: 'feature after the tests' });
    expect((await s.report()).content).toMatch(/older than/i);
    expect((await s.call('run_tests', {})).ok).toBe(true);
    // a file edit in a real turn after the tests (the journal records it; this harness calls the tool host directly)
    const act = 'act_edit_after_tests';
    t.ctx.db.raw.prepare("INSERT INTO activations (id, employee_id, reason, ref_type, ref_id, input, status, created_at) VALUES (?, ?, 'task', 'task', ?, '', 'done', ?)")
      .run(act, s.a.id, s.task.id, new Date().toISOString());
    t.ctx.db.raw.prepare("INSERT INTO tool_ops (id, activation_id, attempt, employee_id, call_id, name, args, args_hash, status, started_at) VALUES ('op_e', ?, 1, ?, 'c', 'edit_file', '{}', 'h', 'done', ?)")
      .run(act, s.a.id, new Date(Date.now() + 5).toISOString());
    expect((await s.report()).content).toMatch(/older than/i);
    await new Promise((r) => setTimeout(r, 10));
    // P1: an edit must also be committed before the work counts (the simulated edit stands for this real one)
    await s.call('write_file', { path: 'feature.js', content: 'y\n' });
    await s.call('commit_work', { message: 'commit the edit' });
    expect((await s.call('run_tests', {})).ok).toBe(true);
    expect((await s.report()).ok).toBe(true);
  });

  it('a test run of another task or by another employee does not count (wrong worktree)', async () => {
    const s = await setup(['test_result']);
    const other = t.ctx.tasks.create({ title: 'Other', projectId: s.p.id, assigneeId: s.a.id }, 'ceo');
    expect((await kit(t).callIn(s.a, other.id, 'run_tests', {})).ok).toBe(true);
    expect((await s.report()).ok).toBe(false);
  });

  it('"file_change" needs a commit the server made for this task; claiming it is not enough', async () => {
    const s = await setup(['file_change']);
    const claimed = await s.report([{ kind: 'file_change', summary: 'I changed app.ts' }]);
    expect(claimed.ok).toBe(false);
    expect(claimed.content).toMatch(/commit_work/);
    await s.call('write_file', { path: 'app.ts', content: 'export {};\n' });
    await s.call('commit_work', { message: 'app' });
    expect((await s.report([{ kind: 'file_change', summary: 'app.ts' }])).ok).toBe(true);
  });

  it('a task outside a code project keeps the old rule: the evidence it names is enough', async () => {
    t = await fast();
    const k = kit(t);
    const a = k.coder('Ada');
    const task = t.ctx.tasks.create({ title: 'Write the memo', assigneeId: a.id, requiredEvidence: ['file_change'] }, 'ceo');
    const o = await k.callIn(a, task.id, 'report_completion', { taskId: task.id, summary: 'Done.', evidence: [{ kind: 'file_change', summary: 'memo.md' }] });
    expect(o.ok, o.content).toBe(true);
  });
});
