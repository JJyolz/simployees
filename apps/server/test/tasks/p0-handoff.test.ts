import { afterEach, describe, expect, it } from 'vitest';
import { createEmployee } from '../../src/org/repo';
import { MAX_TASK_HANDOFFS } from '../../src/tasks/service';
import { makeTestApp } from '../helpers/testApp';

// P0 / C: two agents cannot pass one task back and forth without end; the CEO can still assign it.
let t: Awaited<ReturnType<typeof makeTestApp>> | undefined;
afterEach(async () => { await t?.close(); t = undefined; });

describe('P0-C: task hand-off limit', () => {
  it('agents stop delegating a task after MAX_TASK_HANDOFFS assignments, with a reason; the CEO still can', async () => {
    t = await makeTestApp();
    const dep = t.ctx.org.createDepartment({ name: 'Ops' });
    const mk = (name: string) => createEmployee(t!.ctx.db, { name, role: 'r', provider: 'mock', autonomy: 'manual', departmentId: dep.id } as never);
    const a = mk('Ada'), b = mk('Bob');
    const task = t.ctx.tasks.create({ title: 'Hot potato', assigneeId: a.id }, 'ceo');
    let holder = a.id, other = b.id;
    for (let i = 1; i < MAX_TASK_HANDOFFS; i++) {
      t.ctx.tasks.delegate(task.id, other, holder);
      [holder, other] = [other, holder];
    }
    expect(() => t!.ctx.tasks.delegate(task.id, other, holder)).toThrow(/passed on .* times.*CEO/i);
    const hit = t.ctx.db.raw.prepare("SELECT payload FROM events WHERE type = 'limits.hit'").all() as { payload: string }[];
    expect(hit.map((h) => JSON.parse(h.payload).limit)).toContain('taskHandoffs');
    expect(t.ctx.tasks.assign(task.id, other, 'ceo').assigneeId).toBe(other);
  });
});
