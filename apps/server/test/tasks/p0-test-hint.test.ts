import { afterAll, afterEach, expect, it } from 'vitest';
import { fast, type T } from '../tools/setup';
import { cleanupRepos, kit, makeRepo } from '../git/helpers';

// Found live: qwen2.5:7b wrote Jest tests in a project tested with `node --test`. A task in a code project now says how
// its tests run, so the employee writes tests for that runner.
let t: T;
afterEach(async () => { await t?.close(); t = undefined as any; });
afterAll(cleanupRepos);

it('the turn input of a code-project task names the test command and, for node --test, the runner to use', async () => {
  t = await fast();
  const k = kit(t);
  const a = k.hire('Ada', { autonomy: 'autonomous' });
  const p = await k.project(makeRepo(), [a]);
  await t.inject('PATCH', `/api/projects/${p.id}`, { testCommand: 'node --test' });
  const seen: string[] = [];
  const run = t.mock.runTurn.bind(t.mock);
  t.mock.runTurn = (req, s, sig) => { seen.push(req.input); return run(req, s, sig); };
  t.ctx.tasks.create({ title: 'Build it', projectId: p.id, assigneeId: a.id }, 'ceo');
  await t.ctx.orchestrator.onIdle();
  expect(seen[0]).toMatch(/run with `node --test`/);
  expect(seen[0]).toMatch(/node:test.*node:assert\/strict/);
  expect(seen[0]).toMatch(/no other packages/i);
});
