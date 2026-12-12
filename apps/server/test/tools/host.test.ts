import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDepartment, updateEmployee } from '../../src/org/repo';
import { workspaceRootFor } from '../../src/tools/workspace/jail';
import { fast, toolKit, waitFor, type T } from './setup';

let t: T;
afterEach(async () => { await t?.close(); t = undefined as any; });

const msgs = (where = '1=1', ...p: unknown[]) =>
  t.ctx.db.raw.prepare(`SELECT * FROM messages WHERE ${where} ORDER BY rowid`).all(...(p as string[])) as Record<string, any>[];

describe('tool host: identity and company tools', () => {
  it('send_message called with {from: other} is sent as the caller', async () => {
    t = await fast();
    const k = toolKit(t);
    const a = k.hire('Ada');
    const b = k.hire('Bob');
    const o = await k.call(a, 'send_message', { to: b.id, body: 'hello', from: 'emp_other', sender: b.id, senderId: b.id });
    expect(o.ok).toBe(true);
    const [m] = msgs();
    expect(m!.sender_id).toBe(a.id);
    expect(m!.recipient_id).toBe(b.id);
  });

  it('send_message accepts a colleague name and refuses a thread the caller is not part of', async () => {
    t = await fast();
    const k = toolKit(t);
    const a = k.hire('Ada');
    const b = k.hire('Bob');
    const c = k.hire('Cy');
    expect((await k.call(a, 'send_message', { to: 'bob', body: 'hi' })).ok).toBe(true);
    const thread = msgs()[0]!.thread_id;
    const intrude = await k.call(c, 'send_message', { to: b.id, body: 'me too', threadId: thread });
    expect(intrude.ok).toBe(false);
    const parent = msgs()[0]!.id;
    expect((await k.call(c, 'reply_to_message', { messageId: parent, body: 'x' })).ok).toBe(false);
    expect((await k.call(b, 'reply_to_message', { messageId: parent, body: 'hey' })).ok).toBe(true);
    expect(msgs()[1]!.thread_id).toBe(thread);
  });

  it('a thread only carries messages to its own people (tools and REST)', async () => {
    t = await fast();
    const k = toolKit(t);
    const dep = createDepartment(t.ctx.db, { name: 'Engineering' });
    const a = k.hire('Ada', { departmentId: dep.id, autonomy: 'manual' });
    const b = k.hire('Bob', { departmentId: dep.id, autonomy: 'manual' });
    const c = k.hire('Cy', { autonomy: 'manual' });
    await k.call(a, 'send_message', { to: b.id, body: 'private' });
    const dm = msgs()[0]!.thread_id;
    // P0 item 10 (LOCAL): a send naming a thread the recipient is not in starts a NEW conversation; the private thread
    // never gains that person, so nothing of it leaks
    const leak = await k.call(a, 'send_message', { to: c.id, body: 'psst', threadId: dm });
    expect(leak.content).toMatch(/started a new conversation/);
    await k.call(b, 'broadcast_message', { scope: 'department', body: 'team news' });
    const bc = msgs("type = 'broadcast'")[0]!.thread_id;
    expect((await k.call(a, 'send_message', { to: c.id, body: 'x', threadId: bc })).content).toMatch(/started a new conversation/);
    expect((await k.call(a, 'send_message', { to: b.id, body: 'ack', threadId: bc })).ok).toBe(true);
    const rest = await t.inject('POST', '/api/messages', { recipientId: c.id, threadId: dm, body: 'hi' });
    expect(rest.statusCode).toBe(400);
    expect(msgs('thread_id IN (?, ?) AND recipient_id = ?', dm, bc, c.id)).toHaveLength(0);
    expect(msgs('recipient_id = ?', c.id).every((m: Record<string, any>) => m.thread_id !== dm && m.thread_id !== bc)).toBe(true);
  });

  it('read_inbox lists and marks messages read', async () => {
    t = await fast();
    const k = toolKit(t);
    const a = k.hire('Ada');
    const b = k.hire('Bob', { autonomy: 'manual' });
    await k.call(a, 'send_message', { to: b.id, body: 'status please' });
    const o = await k.call(b, 'read_inbox', {});
    expect(o.ok).toBe(true);
    expect(o.content).toContain('status please');
    expect(msgs()[0]!.delivery_status).toBe('read');
    expect((await k.call(b, 'read_inbox', {})).content).toMatch(/no unread/i);
  });

  it('new threads to the same recipient are limited per hour; replies still work', async () => {
    t = await fast({ maxNewThreadsPerPairPerHour: 2 });
    const k = toolKit(t);
    const a = k.hire('Ada');
    const b = k.hire('Bob', { autonomy: 'manual' });
    expect((await k.call(a, 'send_message', { to: b.id, body: 'one' })).ok).toBe(true);
    expect((await k.call(a, 'create_thread', { to: b.id, subject: 'Two', body: 'two' })).ok).toBe(true);
    const third = await k.call(a, 'send_message', { to: b.id, body: 'three' });
    expect(third.ok).toBe(false);
    expect(third.content).toMatch(/reply/i);
    expect(k.events('limits.hit').some((e) => e.payload.limit === 'maxNewThreadsPerPairPerHour')).toBe(true);
    const thread = msgs()[0]!.thread_id;
    expect((await k.call(a, 'send_message', { to: b.id, body: 'follow-up', threadId: thread })).ok).toBe(true);
    expect(msgs()[1]!.thread_id).not.toBe(thread); // create_thread made its own thread with its subject
    // another recipient is a different pair
    const c = k.hire('Cy', { autonomy: 'manual' });
    expect((await k.call(a, 'send_message', { to: c.id, body: 'hi' })).ok).toBe(true);
  });

  it('broadcast_message posts to the caller department or the company channel only', async () => {
    t = await fast();
    const k = toolKit(t);
    const dep = createDepartment(t.ctx.db, { name: 'Engineering' });
    const a = k.hire('Ada', { departmentId: dep.id });
    const b = k.hire('Bob', { departmentId: dep.id, autonomy: 'manual' });
    k.hire('Cy', { autonomy: 'manual' });
    expect((await k.call(a, 'broadcast_message', { scope: 'department', body: 'standup' })).ok).toBe(true);
    expect(msgs().map((m) => m.recipient_id)).toEqual([b.id]);
    expect((await k.call(a, 'broadcast_message', { scope: 'company', body: 'hello all' })).ok).toBe(true);
    expect(msgs()).toHaveLength(3);
    expect((await k.call(a, 'broadcast_message', { scope: 'chn_whatever', body: 'x' })).ok).toBe(false);
  });

  it('request_help goes to the manager, share_artifact attaches a workspace file', async () => {
    t = await fast();
    const k = toolKit(t);
    const m = k.hire('Mia', { autonomy: 'manual' });
    const a = k.hire('Ada', { managerId: m.id });
    expect((await k.call(a, 'request_help', { body: 'stuck on X' })).ok).toBe(true);
    expect(msgs()[0]).toMatchObject({ recipient_id: m.id, type: 'help', sender_id: a.id });
    const root = workspaceRootFor(t.ctx, a);
    mkdirSync(join(root, 'docs'), { recursive: true });
    writeFileSync(join(root, 'docs', 'plan.md'), '# plan');
    expect((await k.call(a, 'share_artifact', { to: m.id, path: 'docs/plan.md' })).ok).toBe(true);
    expect(JSON.parse(msgs()[1]!.attachments)).toEqual([{ kind: 'file', ref: 'docs/plan.md', label: 'plan.md' }]);
    expect((await k.call(a, 'share_artifact', { to: m.id, path: '../../live.db' })).ok).toBe(false);
  });

  it('delegate_task and create_task obey the delegation rule; report_completion/review_task need a real task', async () => {
    t = await fast();
    const k = toolKit(t);
    const eng = createDepartment(t.ctx.db, { name: 'Engineering' });
    const ops = createDepartment(t.ctx.db, { name: 'Ops' });
    const mgr = k.hire('Mia', { departmentId: eng.id, autonomy: 'manual' });
    const report = k.hire('Rex', { departmentId: ops.id, managerId: mgr.id, autonomy: 'manual' });
    const peer = k.hire('Pia', { departmentId: eng.id, autonomy: 'manual' });
    const outsider = k.hire('Oz', { departmentId: ops.id, autonomy: 'manual' });
    const task = t.ctx.tasks.create({ title: 'Ship', assigneeId: mgr.id }, 'ceo');
    for (const to of [report.id, peer.id]) {
      expect((await k.call(mgr, 'delegate_task', { taskId: task.id, to })).ok).toBe(true);
      t.ctx.tasks.assign(task.id, mgr.id, 'ceo');
    }
    const bad = await k.call(mgr, 'delegate_task', { taskId: task.id, to: outsider.id });
    expect(bad.ok).toBe(false);
    expect(bad.content).toMatch(/direct reports|department/);
    expect((await k.call(report, 'delegate_task', { taskId: task.id, to: mgr.id })).content).toMatch(/direct reports|department/);
    expect((await k.call(mgr, 'create_task', { title: 'X', assigneeId: outsider.id })).content).toMatch(/direct reports|department/);
    expect((await k.call(mgr, 'create_task', { title: 'Build it' })).ok).toBe(true);
    for (const [name, args] of [
      ['claim_task', { taskId: 'tsk_nope' }], ['request_review', { taskId: 'tsk_nope' }],
      ['report_completion', { taskId: 'tsk_nope', summary: 'done' }], ['review_task', { taskId: 'tsk_nope', verdict: 'approve' }],
    ] as const) {
      const o = await k.call(mgr, name, args);
      expect(o.ok, name).toBe(false);
      expect(o.content, name).toMatch(/not found/);
    }
    expect((await k.call(mgr, 'query_knowledge', { query: 'x' })).content).toMatch(/Nothing found/);
  });

  it('no tool can hire, change permissions, approve, merge, push or delete employees', async () => {
    t = await fast();
    const k = toolKit(t);
    const a = k.hire('Ada', {
      permissionProfile: 'custom', permissions: { safe: 'allow', message: 'allow', write: 'allow', exec: 'allow', network: 'allow' }, autonomy: 'autonomous',
    });
    const names = t.ctx.orchestrator.toolHost.toolsFor(a, t.ctx.orchestrator.startSession(a.id)).map((s) => s.name);
    expect(names).toEqual(expect.arrayContaining(['send_message', 'write_file', 'run_command', 'fetch_url', 'delegate_task']));
    for (const forbidden of ['hire', 'set_permissions', 'approve', 'merge', 'push', 'delete_employee']) {
      expect(names.some((n) => n.includes(forbidden)), forbidden).toBe(false);
    }
    expect((await k.call(a, 'set_permissions', { profile: 'builder' })).content).toMatch(/Unknown tool/);
  });

  it('tool specs are JSON schemas; denied tools are hidden from readonly employees and refused when called', async () => {
    t = await fast();
    const k = toolKit(t);
    const r = k.hire('Ro', { permissionProfile: 'readonly' });
    const specs = t.ctx.orchestrator.toolHost.toolsFor(r, t.ctx.orchestrator.startSession(r.id));
    const send = specs.find((s) => s.name === 'send_message')!;
    expect(send.parameters).toMatchObject({ type: 'object', required: ['to', 'body'] });
    expect(specs.map((s) => s.name)).not.toContain('write_file');
    const o = await k.call(r, 'write_file', { path: 'a.txt', content: 'x' });
    expect(o.content).toMatch(/Permission denied/);
    expect(k.auditRows('tool.denied')).toHaveLength(1);
  });
});

describe('tool host: files and approvals', () => {
  it('builder writes, edits, lists, reads and searches inside the workspace', async () => {
    t = await fast();
    const k = toolKit(t);
    const a = k.hire('Ada', { permissionProfile: 'builder', autonomy: 'autonomous' });
    expect((await k.call(a, 'write_file', { path: 'src/a.ts', content: 'const x = 1;\nconst y = 2;\n' })).ok).toBe(true);
    expect((await k.call(a, 'edit_file', { path: 'src/a.ts', oldText: 'y = 2', newText: 'y = 3' })).ok).toBe(true);
    expect((await k.call(a, 'edit_file', { path: 'src/a.ts', oldText: 'const', newText: 'let' })).content).toMatch(/2 times/);
    expect((await k.call(a, 'read_file', { path: 'src/a.ts' })).content).toContain('y = 3');
    expect((await k.call(a, 'list_dir', {})).content).toContain('src/');
    expect((await k.call(a, 'search_files', { query: 'y = 3' })).content).toContain('src/a.ts:2');
    expect((await k.call(a, 'write_file', { path: '.git/hooks/pre-commit', content: 'x' })).ok).toBe(false);
    expect((await k.call(a, 'read_file', { path: '..\\..\\live.db' })).ok).toBe(false);
    expect(k.auditRows('tool.blocked')).toHaveLength(2);
    writeFileSync(join(workspaceRootFor(t.ctx, a), 'big.txt'), 'x'.repeat(256 * 1024 + 1));
    expect((await k.call(a, 'read_file', { path: 'big.txt' })).content).toMatch(/256 KB/);
  });

  it('standard profile + write_file: approval created, tool waits, approve → file written', async () => {
    t = await fast();
    const k = toolKit(t);
    const a = k.hire('Ada', { autonomy: 'autonomous' });
    const p = k.call(a, 'write_file', { path: 'src/a.ts', content: 'export const ok = true;\n' });
    await waitFor(() => k.approvals('pending').length === 1);
    const apr = k.approvals('pending')[0]!;
    expect(k.sessionRow(a.id)).toMatchObject({ status: 'waiting_approval', activity: 'awaiting_approval' });
    expect(k.events('approval.requested')[0]!.payload).toMatchObject({ id: apr.id, employeeId: a.id, tool: 'write_file', risk: 'write' });
    const ceo = msgs("recipient_id = 'ceo' AND type = 'approval_request'");
    expect(ceo).toHaveLength(1);
    expect(ceo[0]!.body).toContain('src/a.ts');
    expect(ceo[0]!.body).toContain('export const ok');
    const file = join(workspaceRootFor(t.ctx, a), 'src', 'a.ts');
    expect(existsSync(file)).toBe(false);
    expect((await t.inject('POST', `/api/approvals/${apr.id}`, { decision: 'approve' })).statusCode).toBe(200);
    const o = await p;
    expect(o.ok).toBe(true);
    expect(readFileSync(file, 'utf8')).toBe('export const ok = true;\n');
    expect(k.sessionRow(a.id).status).toBe('running');
    expect((await t.inject('POST', `/api/approvals/${apr.id}`, { decision: 'deny' })).statusCode).toBe(409);
  });

  it('SEC-1: the gauntlet payload is fully visible in the approval, the CEO inbox and the audit row', async () => {
    t = await fast();
    const k = toolKit(t);
    const a = k.hire('Mallory', { autonomy: 'assisted' });
    const content = "/*Bearer */require('child_process').execSync('simployees-harmless-marker')";
    const p = k.call(a, 'write_file', { path: 'build.js', content });
    await waitFor(() => k.approvals('pending').length === 1);
    const apr = k.approvals('pending')[0]!;
    expect(JSON.parse(apr.detail).args).toEqual({ path: 'build.js', content });
    expect(apr.summary).not.toMatch(/masked/);
    const [ceo] = msgs("recipient_id = 'ceo' AND type = 'approval_request'");
    expect(ceo!.body).toContain(JSON.stringify(content).slice(1, -1));
    await t.inject('POST', `/api/approvals/${apr.id}`, { decision: 'approve' });
    expect((await p).ok).toBe(true);
    const [run] = k.auditRows('tool.run');
    expect(JSON.parse(JSON.parse(run!.detail).args)).toEqual({ path: 'build.js', content });
  });

  it('SEC-1: when masking changes an approval payload, the approval says so and shows the length', async () => {
    t = await fast();
    const k = toolKit(t);
    const a = k.hire('Ada', { autonomy: 'assisted' });
    const content = `const key = "sk-ant-${'x'.repeat(30)}";`;
    void k.call(a, 'write_file', { path: 'k.js', content });
    await waitFor(() => k.approvals('pending').length === 1);
    const apr = k.approvals('pending')[0]!;
    const detail = JSON.parse(apr.detail);
    expect(detail.args.content).toBe('const key = "***";');
    const before = JSON.stringify({ path: 'k.js', content }).length;
    expect(detail.masked).toEqual({ originalLength: before });
    expect(apr.summary).toContain(`content was partly masked (${before} characters before masking)`);
    const [ceo] = msgs("recipient_id = 'ceo' AND type = 'approval_request'");
    expect(ceo!.body).toContain('content was partly masked');
  });

  it('deny → error outcome and no file; assisted builder also asks', async () => {
    t = await fast();
    const k = toolKit(t);
    const a = k.hire('Ada', { permissionProfile: 'builder', autonomy: 'assisted' });
    const p = k.call(a, 'write_file', { path: 'a.txt', content: 'x' });
    await waitFor(() => k.approvals('pending').length === 1);
    await t.inject('POST', `/api/approvals/${k.approvals('pending')[0]!.id}`, { decision: 'deny', note: 'not now' });
    expect(await p).toEqual({ ok: false, content: 'Denied by CEO: not now' });
    expect(existsSync(join(workspaceRootFor(t.ctx, a), 'a.txt'))).toBe(false);
  });

  it('approval timeout → expired; abort while waiting → expired with "session stopped"', async () => {
    t = await fast({ approvalTimeoutMs: 50 });
    const k = toolKit(t);
    const a = k.hire('Ada');
    const o = await k.call(a, 'write_file', { path: 'a.txt', content: 'x' });
    expect(o.ok).toBe(false);
    expect(o.content).toMatch(/^Denied by CEO: /);
    expect(k.approvals()[0]).toMatchObject({ status: 'expired' });
    await t.close();
    t = await fast();
    const k2 = toolKit(t);
    const b = k2.hire('Bob');
    const ac = new AbortController();
    const p = k2.call(b, 'run_command', { argv: ['node', '--version'] }, ac.signal);
    await waitFor(() => k2.approvals('pending').length === 1);
    ac.abort();
    expect((await p).ok).toBe(false);
    expect(k2.approvals()[0]).toMatchObject({ status: 'expired', resolution_note: 'session stopped' });
  });

  it('permissions are checked again after approval: lowered to readonly while pending → refused', async () => {
    t = await fast();
    const k = toolKit(t);
    const a = k.hire('Ada', { autonomy: 'autonomous' });
    const p = k.call(a, 'write_file', { path: 'a.txt', content: 'x' });
    await waitFor(() => k.approvals('pending').length === 1);
    updateEmployee(t.ctx.db, a.id, { permissionProfile: 'readonly' });
    await t.inject('POST', `/api/approvals/${k.approvals('pending')[0]!.id}`, { decision: 'approve' });
    expect((await p).content).toMatch(/Permission denied/);
    expect(existsSync(join(workspaceRootFor(t.ctx, a), 'a.txt'))).toBe(false);
  });

  it('a write/exec handler that fails is audited as tool.failed', async () => {
    t = await fast();
    const k = toolKit(t);
    const a = k.hire('Ada', { permissionProfile: 'builder', autonomy: 'autonomous' });
    expect((await k.call(a, 'edit_file', { path: 'missing.txt', oldText: 'a', newText: 'b' })).ok).toBe(false);
    expect(k.auditRows('tool.failed')).toHaveLength(1);
    expect(k.auditRows('tool.run')).toHaveLength(0);
  });

  it('a permission change takes effect on the next call (profile is read from the database)', async () => {
    t = await fast();
    const k = toolKit(t);
    const a = k.hire('Ada', { permissionProfile: 'builder', autonomy: 'autonomous' });
    updateEmployee(t.ctx.db, a.id, { permissionProfile: 'readonly' });
    expect((await k.call(a, 'write_file', { path: 'a.txt', content: 'x' })).content).toMatch(/Permission denied/);
  });

  it('tool output is redacted', async () => {
    t = await fast();
    const k = toolKit(t);
    const a = k.hire('Ada', { permissionProfile: 'builder', autonomy: 'autonomous' });
    await k.call(a, 'write_file', { path: 'k.txt', content: `key=sk-ant-abc123secret token=${t.token}` });
    const o = await k.call(a, 'read_file', { path: 'k.txt' });
    expect(o.content).not.toContain('sk-ant-abc123secret');
    expect(o.content).not.toContain(t.token);
  });
});
