import { afterAll, afterEach, expect, it } from 'vitest';
import { fast, type T } from '../tools/setup';
import { cleanupRepos, kit, makeRepo } from '../git/helpers';

/**
 * Found live in the Claude Code CLI trial (run 1): a manager working on a project task created sub-tasks for her
 * reports with create_task; they had no project, so the implementer's commit_work was refused and nothing could be
 * merged. A task created while working on a project task now belongs to that project and hangs under it.
 */
let t: T;
afterEach(async () => { await t?.close(); t = undefined as any; });
afterAll(cleanupRepos);

it('a sub-task created during a project task belongs to that project, so its assignee can commit', async () => {
  t = await fast({ commandAllowlist: ['node', 'git'] });
  const k = kit(t);
  const mia = k.coder('Mia');
  const ivan = k.coder('Ivan');
  const vera = k.coder('Vera');
  t.ctx.db.raw.prepare('UPDATE employees SET manager_id = ? WHERE id = ?').run(mia.id, vera.id);
  t.ctx.db.raw.prepare('UPDATE employees SET manager_id = ? WHERE id = ?').run(mia.id, ivan.id);
  const p = await k.project(makeRepo({ 'README.md': '# x\n' }), [mia, ivan, vera]);
  const lead = (await t.inject('POST', '/api/tasks', { title: 'Lead: build it', projectId: p.id, assigneeId: mia.id })).json() as { id: string };
  const made = await k.callIn(mia, lead.id, 'create_task', { title: 'Implement it', assigneeId: 'Ivan' });
  expect(made.ok, made.content).toBe(true);
  const sub = t.ctx.tasks.list({ assigneeId: ivan.id })[0]!;
  expect(sub).toMatchObject({ projectId: p.id, parentId: lead.id });
  // found in trial run 2: without required evidence the work could never be verified or merged
  expect((await t.inject('GET', `/api/tasks/${sub.id}`)).json().verification.requiredEvidence).toEqual(['file_change', 'test_result']);
  const review = await k.callIn(mia, lead.id, 'create_task', { title: 'Review it', assigneeId: 'Vera', requiredEvidence: ['test_result'] });
  expect(review.ok, review.content).toBe(true);
  const check = t.ctx.tasks.list({ assigneeId: vera.id })[0]!;
  expect(check).toMatchObject({ projectId: p.id, parentId: lead.id });
  expect((await t.inject('GET', `/api/tasks/${check.id}`)).json().verification.requiredEvidence).toEqual(['test_result']);
  await t.ctx.git.ensureWorktree(p.id, ivan.id);
  await k.callIn(ivan, sub.id, 'write_file', { path: 'a.js', content: 'export const a = 1;\n' });
  const c = await k.callIn(ivan, sub.id, 'commit_work', { message: 'feat: a' });
  expect(c.ok, c.content).toBe(true);
});

it('outside a project task, create_task stays as before (no project)', async () => {
  t = await fast();
  const k = kit(t);
  const mia = k.coder('Mia');
  const r = await k.call(mia, 'create_task', { title: 'Plan the week' });
  expect(r.ok).toBe(true);
  expect(t.ctx.tasks.list({}).find((x) => x.title === 'Plan the week')!.projectId).toBeNull();
});
