import { afterEach, describe, expect, it } from 'vitest';
import { fast, toolKit, type T } from '../tools/setup';

let t: T;
afterEach(async () => { await t?.close(); t = undefined as any; });

describe('project board (Kanban moves and the dependency graph)', () => {
  it('moves a task by the transition rules and explains an illegal move', async () => {
    t = await fast();
    const a = toolKit(t).hire('Ada', { autonomy: 'manual' });
    const p = (await t.inject('POST', '/api/projects', { name: 'Board', members: [{ employeeId: a.id }] })).json();
    const task = (await t.inject('POST', '/api/tasks', { title: 'T', projectId: p.id, assigneeId: a.id })).json();
    const move = (status: string) => t.inject('POST', `/api/tasks/${task.id}/status`, { status });
    expect((await move('in_progress')).json().status).toBe('in_progress');
    const bad = await move('backlog');
    expect(bad.statusCode).toBe(409);
    expect(bad.json().error.message).toBe('Cannot move a task from in_progress to backlog.');
    expect((await move('completed')).statusCode).toBe(409); // only through approval
    expect((await move('cancelled')).json().status).toBe('cancelled');
  });

  it('lists the dependencies of a project', async () => {
    t = await fast();
    const p = (await t.inject('POST', '/api/projects', { name: 'Deps' })).json();
    const a = (await t.inject('POST', '/api/tasks', { title: 'A', projectId: p.id })).json();
    const b = (await t.inject('POST', '/api/tasks', { title: 'B', projectId: p.id, dependsOn: [a.id] })).json();
    await t.inject('POST', '/api/tasks', { title: 'Other' });
    expect((await t.inject('GET', `/api/projects/${p.id}/dependencies`)).json()).toEqual([{ taskId: b.id, dependsOnId: a.id }]);
  });
});
