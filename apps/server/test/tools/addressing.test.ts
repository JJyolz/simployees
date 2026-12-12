import { afterEach, describe, expect, it } from 'vitest';
import { createDepartment, updateEmployee } from '../../src/org/repo';
import { buildSystemPrompt } from '../../src/orchestrator/prompt';
import { fast, toolKit, type T } from './setup';

let t: T;
afterEach(async () => { await t?.close(); t = undefined as any; });

const recipient = (t: T, id: string) =>
  (t.ctx.db.raw.prepare('SELECT recipient_id FROM messages WHERE sender_id = ? ORDER BY rowid DESC LIMIT 1').get(id) as { recipient_id: string } | undefined)?.recipient_id;

describe('colleagues are addressed by name or id', () => {
  it('send_message to a first name resolves case-insensitively ("bea" → Bea Novak)', async () => {
    t = await fast();
    const k = toolKit(t);
    const ada = k.hire('Ada Lovelace');
    const bea = k.hire('Bea Novak');
    const r = await k.call(ada, 'send_message', { to: 'bea', body: 'hi' });
    expect(r.ok).toBe(true);
    expect(recipient(t, ada.id)).toBe(bea.id);
    expect((await k.call(ada, 'send_message', { to: 'BEA NOVAK', body: 'hi again', threadId: undefined })).ok).toBe(true);
  });

  it('an ambiguous first name is refused with the candidates (name, title, department)', async () => {
    t = await fast();
    const k = toolKit(t);
    const dep = createDepartment(t.ctx.db, { name: 'Engineering' });
    const ada = k.hire('Ada');
    k.hire('Sam Lee', { title: 'Backend engineer', departmentId: dep.id });
    k.hire('Sam Ortiz', { title: 'Designer' });
    const r = await k.call(ada, 'send_message', { to: 'Sam', body: 'hi' });
    expect(r.ok).toBe(false);
    expect(r.content).toMatch(/Several colleagues match "Sam"/);
    expect(r.content).toContain('Sam Lee (Backend engineer, Engineering)');
    expect(r.content).toContain('Sam Ortiz (Designer');
  });

  it('an unknown name or a made-up id is refused with a list of colleagues; archived and self are not candidates', async () => {
    t = await fast();
    const k = toolKit(t);
    const ada = k.hire('Ada');
    k.hire('Omar Haddad', { title: 'Engineer' });
    const gone = k.hire('Zed');
    updateEmployee(t.ctx.db, gone.id, { status: 'archived' });
    for (const to of ['Nobody', 'emp_00000000-0000-0000-0000-000000000000', 'Zed']) {
      const r = await k.call(ada, 'send_message', { to, body: 'hi' });
      expect(r.ok).toBe(false);
      expect(r.content).toContain('Omar Haddad (Engineer');
      expect(r.content).not.toContain('Zed (');
      expect(r.content).not.toContain('Ada (');
    }
  });

  it('delegate_task and request_review take a name too', async () => {
    t = await fast();
    const k = toolKit(t);
    const dep = createDepartment(t.ctx.db, { name: 'Engineering' });
    const ada = k.hire('Ada', { departmentId: dep.id });
    const bea = k.hire('Bea Novak', { departmentId: dep.id });
    const created = await k.call(ada, 'create_task', { title: 'Write docs' });
    expect(created.ok).toBe(true);
    const taskId = /task (tsk_[\w-]+)/.exec(created.content)![1]!;
    expect((await k.call(ada, 'delegate_task', { taskId, to: 'bea' })).ok).toBe(true);
    expect(t.ctx.tasks.get(taskId).assigneeId).toBe(bea.id);
    expect((await k.call(bea, 'set_task_status', { taskId, status: 'in_progress' })).ok).toBe(true);
    const review = await k.call(bea, 'request_review', { taskId, reviewerId: 'ADA', note: 'done' });
    expect(review.content).toContain('in_review');
    expect(t.ctx.tasks.get(taskId).reviewerId).toBe(ada.id);
    const own = await k.call(ada, 'create_task', { title: 'My own', assigneeId: 'Ada' });
    expect(t.ctx.tasks.get(/task (tsk_[\w-]+)/.exec(own.content)![1]!).assigneeId).toBe(ada.id);
    await t.ctx.orchestrator.onIdle();
  });
});

describe('system prompt roster', () => {
  it('lists active colleagues as name — title — department — id, excluding self and archived', async () => {
    t = await fast();
    const k = toolKit(t);
    const dep = createDepartment(t.ctx.db, { name: 'Engineering' });
    const ada = k.hire('Ada', { title: 'Lead' });
    const bea = k.hire('Bea Novak', { title: 'Writer', departmentId: dep.id });
    const gone = k.hire('Zed');
    updateEmployee(t.ctx.db, gone.id, { status: 'archived' });
    const act = t.ctx.orchestrator.enqueue({ employeeId: ada.id, reason: 'manual', input: 'x' })!;
    const p = buildSystemPrompt(t.ctx, ada, act);
    expect(p).toContain(`- Bea Novak — Writer — Engineering — ${bea.id}`);
    expect(p).not.toContain(ada.id);
    expect(p).not.toContain('Zed');
    expect(p).toMatch(/name or id/);
    await t.ctx.orchestrator.onIdle();
  });

  it('caps the roster at 30 with a "+N more" note', async () => {
    t = await fast({ maxActivationsPerEmployeePerHour: 100 });
    const k = toolKit(t);
    const ada = k.hire('Ada');
    for (let i = 0; i < 33; i++) k.hire(`Worker ${i}`);
    const act = t.ctx.orchestrator.enqueue({ employeeId: ada.id, reason: 'manual', input: 'x' })!;
    const p = buildSystemPrompt(t.ctx, ada, act);
    expect(p.match(/^- Worker /gm)).toHaveLength(30);
    expect(p).toContain('+3 more');
    await t.ctx.orchestrator.onIdle();
  });
});
