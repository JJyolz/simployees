import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { fast, type T } from '../tools/setup';
import { cleanupRepos, kit, makeRepo } from '../git/helpers';

/**
 * P0 item: evidence freshness covers changes made outside write_file/edit_file. A test run on a worktree with
 * uncommitted changes does not count, and a command that ran after the latest passing run makes it stale.
 */
let t: T;
afterEach(async () => { await t?.close(); t = undefined as any; });
afterAll(cleanupRepos);

async function setup() {
  t = await fast({ commandAllowlist: ['node', 'git'] });
  const k = kit(t);
  const a = k.coder('Ada');
  const repo = makeRepo({ 'test.js': 'process.exit(0);\n', 'touch.js': 'require("fs").writeFileSync("made-by-command.txt", "x");\n' });
  const p = await k.project(repo, [a]);
  await t.inject('PATCH', `/api/projects/${p.id}`, { testCommand: 'node test.js' });
  await t.ctx.git.ensureWorktree(p.id, a.id);
  const task = (await t.inject('POST', '/api/tasks', { title: 'Build it', projectId: p.id, assigneeId: a.id, requiredEvidence: ['file_change', 'test_result'] })).json();
  const call = (name: string, args: unknown) => k.callIn(a, task.id, name, args);
  const v = async () => (await t.inject('GET', `/api/tasks/${task.id}`)).json().verification as { status: string; reasons: string[] };
  await call('write_file', { path: 'app.js', content: 'export const v = 1;\n' });
  await call('commit_work', { message: 'app' });
  return { k, a, task, call, v };
}

describe('P0: evidence freshness beyond the file tools', () => {
  it('a test run on uncommitted changes does not verify the commit', async () => {
    const s = await setup();
    await s.call('write_file', { path: 'extra.js', content: 'not committed\n' });
    expect((await s.call('run_tests', {})).ok).toBe(true);
    const v = await s.v();
    expect(v.status).toBe('unverified');
    expect(v.reasons.join(' ')).toMatch(/tested uncommitted changes/i);
    await s.call('commit_work', { message: 'extra' });
    expect((await s.call('run_tests', {})).ok).toBe(true);
    expect((await s.v()).status).toBe('verified');
  });

  it('a command after the latest passing run (a real turn, journaled) makes it stale until the tests run again', async () => {
    const s = await setup();
    expect((await s.call('run_tests', {})).ok).toBe(true);
    expect((await s.v()).status).toBe('verified');
    t.mock.script(s.a.id, [{ tool: 'run_command', args: { argv: ['node', 'touch.js'] } }, { text: 'ran it' }]);
    t.ctx.orchestrator.enqueue({ employeeId: s.a.id, reason: 'manual', refType: 'task', refId: s.task.id, input: 'run touch.js' });
    await t.ctx.orchestrator.onIdle();
    const v = await s.v();
    expect(v.status).toBe('unverified');
    expect(v.reasons.join(' ')).toMatch(/command ran after the latest passing test run/i);
    // the command left an uncommitted file: the next run is on a dirty tree, so commit first
    expect((await s.call('run_tests', {})).ok).toBe(true);
    expect((await s.v()).reasons.join(' ')).toMatch(/tested uncommitted changes/i);
    await s.call('commit_work', { message: 'command output' });
    expect((await s.call('run_tests', {})).ok).toBe(true);
    expect((await s.v()).status).toBe('verified');
  });
});
