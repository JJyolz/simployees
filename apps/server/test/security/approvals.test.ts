import { afterEach, describe, expect, it } from 'vitest';
import { createEmployee } from '../../src/org/repo';
import { TEST_PORT } from '../helpers/testApp';
import { fast, type T } from '../tools/setup';

let t: T;
afterEach(async () => { await t?.close(); t = undefined as any; });

async function setup(settings = {}) {
  t = await fast(settings);
  const emp = createEmployee(t.ctx.db, { name: 'Ada', role: 'dev', provider: 'mock' });
  const session = t.ctx.orchestrator.startSession(emp.id);
  const request = () => t.ctx.approvals.request({
    employeeId: emp.id, sessionId: session.id, tool: 'write_file', risk: 'write',
    summary: 'write 1 byte to a.txt', args: { path: 'a.txt', content: 'x', apiKey: 'sk-ant-zzzzzzzz' },
  });
  return { emp, session, request };
}

describe('approvals', () => {
  it('request stores a row, emits approval.requested and messages the CEO with redacted args', async () => {
    const { emp, request } = await setup();
    const a = request();
    // the apiKey argument is masked, so the approval says the content was partly masked (SEC-1)
    const summary = `write 1 byte to a.txt; content was partly masked (${JSON.stringify({ path: 'a.txt', content: 'x', apiKey: 'sk-ant-zzzzzzzz' }).length} characters before masking)`;
    expect(a).toMatchObject({ status: 'pending', employeeId: emp.id, kind: 'tool', summary });
    const ev = t.ctx.bus.since(0).find((e) => e.type === 'approval.requested')!;
    expect(ev.payload).toEqual({ id: a.id, employeeId: emp.id, tool: 'write_file', summary, risk: 'write' });
    const [m] = t.ctx.messaging.inbox('ceo');
    expect(m).toMatchObject({ type: 'approval_request', senderId: 'system' });
    expect(m!.body).toContain('a.txt');
    expect(m!.body).not.toContain('sk-ant-zzzzzzzz');
  });

  it('wait resolves on approve and on deny', async () => {
    const { request } = await setup();
    const a = request();
    const w = t.ctx.approvals.wait(a.id, new AbortController().signal, 60_000);
    t.ctx.approvals.resolve(a.id, 'approve', 'go');
    expect(await w).toEqual({ status: 'approved', note: 'go' });
    const b = request();
    const w2 = t.ctx.approvals.wait(b.id, new AbortController().signal, 60_000);
    t.ctx.approvals.resolve(b.id, 'deny');
    expect((await w2).status).toBe('denied');
    // waiting on an already-resolved approval returns its result at once
    expect((await t.ctx.approvals.wait(b.id, new AbortController().signal, 60_000)).status).toBe('denied');
    expect(t.ctx.bus.since(0).filter((e) => e.type === 'approval.resolved').map((e) => e.payload.status)).toEqual(['approved', 'denied']);
  });

  it('wait expires on timeout and rejects promptly on abort', async () => {
    const { request } = await setup();
    const a = request();
    expect((await t.ctx.approvals.wait(a.id, new AbortController().signal, 20)).status).toBe('expired');
    expect(t.ctx.approvals.get(a.id)!.status).toBe('expired');
    const b = request();
    const ac = new AbortController();
    const w = t.ctx.approvals.wait(b.id, ac.signal, 60_000);
    ac.abort();
    await expect(w).rejects.toThrow();
    expect(t.ctx.approvals.get(b.id)).toMatchObject({ status: 'expired', resolutionNote: 'session stopped' });
  });

  it('REST: list pending, resolve once (second resolve → 409), unknown → 404, audited', async () => {
    const { request } = await setup();
    const a = request();
    request();
    const list = await t.inject('GET', '/api/approvals?status=pending');
    expect(list.statusCode).toBe(200);
    expect(list.json()).toHaveLength(2);
    const r = await t.inject('POST', `/api/approvals/${a.id}`, { decision: 'deny', note: 'no' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ id: a.id, status: 'denied', resolutionNote: 'no' });
    expect((await t.inject('POST', `/api/approvals/${a.id}`, { decision: 'approve' })).statusCode).toBe(409);
    expect((await t.inject('POST', '/api/approvals/apr_nope', { decision: 'approve' })).statusCode).toBe(404);
    expect((await t.inject('POST', `/api/approvals/${a.id}`, { decision: 'maybe' })).statusCode).toBe(400);
    expect((await t.inject('GET', '/api/approvals?status=pending')).json()).toHaveLength(1);
    const audit = t.ctx.db.raw.prepare("SELECT * FROM audit_log WHERE action = 'approval.resolve'").all() as any[];
    expect(audit).toHaveLength(1);
    expect(audit[0].actor).toBe('ceo');
  });

  it('permissions change only through the token-protected CEO API', async () => {
    const { emp } = await setup();
    const noToken = await t.app.inject({
      method: 'PATCH', url: `/api/employees/${emp.id}`, payload: { permissionProfile: 'builder' },
      headers: { host: `127.0.0.1:${TEST_PORT}` },
    });
    expect(noToken.statusCode).toBe(401);
    const noTokenApprove = await t.app.inject({
      method: 'POST', url: '/api/approvals/apr_x', payload: { decision: 'approve' }, headers: { host: `127.0.0.1:${TEST_PORT}` },
    });
    expect(noTokenApprove.statusCode).toBe(401);
  });
});
