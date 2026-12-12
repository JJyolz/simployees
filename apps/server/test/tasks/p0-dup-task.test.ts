import { afterEach, expect, it } from 'vitest';
import { createEmployee } from '../../src/org/repo';
import { makeTestApp } from '../helpers/testApp';

// Found live twice (qwen2.5:7b): an employee given a task creates a copy of it, works on the copy and reports the copy
// complete, so the real task never moves. create_task now refuses a copy of a task the caller already holds.
let t: Awaited<ReturnType<typeof makeTestApp>> | undefined;
afterEach(async () => { await t?.close(); t = undefined; });

it('an employee cannot create a copy of a task they already hold; the refusal names the real task', async () => {
  t = await makeTestApp();
  const a = createEmployee(t.ctx.db, { name: 'Mia', role: 'r', provider: 'mock', autonomy: 'manual' } as never);
  const real = t.ctx.tasks.create({ title: '1. Specify', description: 'Write SPEC.md for toCsv.', assigneeId: a.id }, 'ceo');
  const s = t.ctx.orchestrator.startSession(a.id);
  const call = (title: string) => t!.ctx.orchestrator.toolHost.execute(a, s, { id: 'c', name: 'create_task', args: { title, assigneeId: 'Mia' } }, new AbortController().signal);
  const o = await call('1. Specify for toCsv(rows, columns) in src/csv.js');
  expect(o.ok).toBe(false);
  expect(o.content).toContain(real.id);
  expect(o.content).toMatch(/report_completion.*taskId/);
  // benchmark run B: the copy was reworded, so the title check missed it; any task for herself is refused now
  const reworded = await call('Spec for toCsv(rows, columns) function');
  expect(reworded.ok).toBe(false);
  expect(reworded.content).toContain(real.id);
  // the bench B pattern: an unassigned copy, then claiming it
  const pooled = await t.ctx.orchestrator.toolHost.execute(a, s, { id: 'p', name: 'create_task', args: { title: 'Spec for toCsv' } }, new AbortController().signal);
  expect(pooled.ok).toBe(true);
  const pooledId = /task (tsk_[\w-]+)/.exec(pooled.content)![1]!;
  const claim = await t.ctx.orchestrator.toolHost.execute(a, s, { id: 'q', name: 'claim_task', args: { taskId: pooledId } }, new AbortController().signal);
  expect(claim.ok).toBe(false);
  expect(claim.content).toContain(real.id);
  // handing part of it to a report is fine
  const ivan = createEmployee(t.ctx.db, { name: 'Ivan', role: 'r', provider: 'mock', autonomy: 'manual', managerId: a.id } as never);
  const give = await t.ctx.orchestrator.toolHost.execute(a, s, { id: 'd', name: 'create_task', args: { title: 'Draft the quoting table', assigneeId: ivan.id } }, new AbortController().signal);
  expect(give.ok, give.content).toBe(true);
  // with nothing else on her desk, a task for herself is fine
  t.ctx.tasks.cancel(real.id, 'ceo');
  expect((await call('Write the release notes')).ok).toBe(true);
});

it('request_review with the CEO as reviewer says what to do instead (found live)', async () => {
  t = await makeTestApp();
  const a = createEmployee(t.ctx.db, { name: 'Vera', role: 'r', provider: 'mock', autonomy: 'manual' } as never);
  const task = t.ctx.tasks.create({ title: '3. Independent review', assigneeId: a.id }, 'ceo');
  const s = t.ctx.orchestrator.startSession(a.id);
  const o = await t.ctx.orchestrator.toolHost.execute(a, s, { id: 'r', name: 'request_review', args: { taskId: task.id, reviewerId: 'ceo' } }, new AbortController().signal);
  expect(o.ok).toBe(false);
  expect(o.content).toMatch(/report_completion with taskId/);
  expect(o.content).toContain(task.id);
});

it('request_review naming the CEO goes to the task\'s own reviewer when it has one (found live)', async () => {
  t = await makeTestApp();
  const a = createEmployee(t.ctx.db, { name: 'Ivan', role: 'r', provider: 'mock', autonomy: 'manual' } as never);
  const v = createEmployee(t.ctx.db, { name: 'Vera', role: 'r', provider: 'mock', autonomy: 'manual' } as never);
  const task = t.ctx.tasks.create({ title: 'Greeting', assigneeId: a.id, reviewerId: v.id }, 'ceo');
  t.ctx.tasks.transition(task.id, 'in_progress', a.id);
  const s = t.ctx.orchestrator.startSession(a.id);
  const o = await t.ctx.orchestrator.toolHost.execute(a, s, { id: 'r', name: 'request_review', args: { taskId: task.id, reviewerId: 'ceo', note: 'Welcome to Simployees.' } }, new AbortController().signal);
  expect(o.ok, o.content).toBe(true);
  expect(t.ctx.tasks.get(task.id)).toMatchObject({ status: 'in_review', reviewerId: v.id });
});
