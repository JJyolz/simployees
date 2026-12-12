import { afterAll, afterEach, expect, it } from 'vitest';
import { fast, type T } from '../tools/setup';
import { cleanupRepos, kit, makeRepo } from './helpers';

/**
 * Found live in LOCAL benchmark run D: a hard kill landed between `git commit` and the server's record of it
 * (task_commits). After the restart the work was on the branch, every commit_work said "Nothing to commit", and the
 * task could never be completed. commit_work now adopts the employee's own unrecorded branch tip for the task.
 */
let t: T;
afterEach(async () => { await t?.close(); t = undefined as any; });
afterAll(cleanupRepos);

it('a commit made before a crash but never recorded is recorded for the task on the next commit_work, once', async () => {
  t = await fast({ commandAllowlist: ['node', 'git'] });
  const k = kit(t);
  const a = k.coder('Ada');
  const p = await k.project(makeRepo({ 'test.js': 'process.exit(0);\n' }), [a]);
  const ws = await t.ctx.git.ensureWorktree(p.id, a.id);
  const task = (await t.inject('POST', '/api/tasks', { title: 'Spec', projectId: p.id, assigneeId: a.id, requiredEvidence: ['file_change'] })).json() as { id: string };
  const call = (name: string, args: unknown) => k.callIn(a, task.id, name, args);
  await call('write_file', { path: 'SPEC.md', content: '# spec\n' });
  // the crash: git committed, the record was never written
  const lost = await t.ctx.git.commitAll(ws, a, 'feat: spec', null);
  const commits = () => t.ctx.db.raw.prepare('SELECT sha FROM task_commits WHERE task_id = ?').all(task.id) as { sha: string }[];
  expect(commits()).toEqual([]);
  const again = await call('commit_work', { message: 'feat: spec' });
  expect(again.ok, again.content).toBe(true);
  expect(again.content).toMatch(/already committed/i);
  expect(commits()).toEqual([{ sha: lost.sha }]);
  expect((await call('report_completion', { taskId: task.id, summary: 'done', evidence: [] })).ok).toBe(true);
  // nothing new and already recorded: still "nothing to commit"
  const third = await call('commit_work', { message: 'x' });
  expect(third.ok).toBe(false);
  expect(third.content).toMatch(/Nothing to commit/);
});
