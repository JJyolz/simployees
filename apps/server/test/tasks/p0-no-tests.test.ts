import { afterAll, afterEach, expect, it } from 'vitest';
import { fast, type T } from '../tools/setup';
import { cleanupRepos, kit, makeRepo } from '../git/helpers';

/**
 * Found live in LOCAL benchmark run E: a stub that throws "Not implemented yet" was verified and merged, because
 * `node --test` with no test files exits 0. A passing run that ran no tests is not test evidence.
 */
let t: T;
afterEach(async () => { await t?.close(); t = undefined as any; });
afterAll(cleanupRepos);

it('a test run that ran no tests does not verify a task, and the employee is told so', async () => {
  t = await fast({ commandAllowlist: ['node', 'git'] });
  const k = kit(t);
  const a = k.coder('Ivan');
  const p = await k.project(makeRepo({ 'README.md': '# x\n' }), [a]);
  await t.inject('PATCH', `/api/projects/${p.id}`, { testCommand: 'node --test' });
  await t.ctx.git.ensureWorktree(p.id, a.id);
  const task = (await t.inject('POST', '/api/tasks', { title: 'Implement', projectId: p.id, assigneeId: a.id, requiredEvidence: ['file_change', 'test_result'] })).json() as { id: string };
  const call = (name: string, args: unknown) => k.callIn(a, task.id, name, args);
  await call('write_file', { path: 'src/csv.js', content: "export function toCsv() { throw new TypeError('Not implemented yet'); }\n" });
  expect((await call('commit_work', { message: 'stub' })).ok).toBe(true);
  const run = await call('run_tests', {});
  expect(run.content).toMatch(/No tests ran/);
  const v = (await t.inject('GET', `/api/tasks/${task.id}`)).json().verification;
  expect(v.status).not.toBe('verified');
  expect(v.reasons.join(' ')).toMatch(/ran no tests/);
});
