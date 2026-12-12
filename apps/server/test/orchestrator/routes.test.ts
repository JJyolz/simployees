import { afterEach, describe, expect, it } from 'vitest';
import { makeTestApp } from '../helpers/testApp';

let t: Awaited<ReturnType<typeof makeTestApp>>;
afterEach(async () => { await t?.close(); t = undefined as any; });

const hire = async () => (await t.inject('POST', '/api/employees', { name: 'Ada', role: 'Engineer', provider: 'mock' })).json();

describe('session routes', () => {
  it('activate runs a turn; sessions list and session detail show history and events', async () => {
    t = await makeTestApp();
    const e = await hire();
    t.mock.script(e.id, [{ text: 'hello CEO' }]);
    const r = await t.inject('POST', `/api/employees/${e.id}/activate`, { input: 'status?' });
    expect(r.statusCode).toBe(202);
    expect(r.json().activation.status).toBe('queued');
    await t.ctx.orchestrator.onIdle();
    const list = (await t.inject('GET', `/api/employees/${e.id}/sessions`)).json();
    expect(list).toHaveLength(1);
    const detail = (await t.inject('GET', `/api/sessions/${list[0].id}`)).json();
    expect(detail.session.status).toBe('idle');
    expect(detail.history.map((m: any) => m.content)).toEqual(['status?', 'hello CEO']);
    expect(detail.events.map((x: any) => x.type)).toContain('turn.ended');
    expect((await t.inject('GET', '/api/sessions/ses_nope')).statusCode).toBe(404);
  });

  it('activate without input only starts a session', async () => {
    t = await makeTestApp();
    const e = await hire();
    const r = await t.inject('POST', `/api/employees/${e.id}/activate`, {});
    expect(r.statusCode).toBe(202);
    expect(r.json().activation).toBeNull();
    expect(r.json().session.status).toBe('idle');
    await t.ctx.orchestrator.onIdle();
    expect(t.ctx.bus.since(0).some((x) => x.type === 'turn.started')).toBe(false);
  });

  it('activate is 404 for unknown and 429 when the hourly limit is hit', async () => {
    t = await makeTestApp({ settings: { maxActivationsPerEmployeePerHour: 1 } });
    expect((await t.inject('POST', '/api/employees/emp_nope/activate', { input: 'x' })).statusCode).toBe(404);
    const e = await hire();
    expect((await t.inject('POST', `/api/employees/${e.id}/activate`, { input: 'x' })).statusCode).toBe(202);
    const r = await t.inject('POST', `/api/employees/${e.id}/activate`, { input: 'y' });
    expect(r.statusCode).toBe(429);
    expect(r.json().error.code).toBe('limit');
    await t.ctx.orchestrator.onIdle();
  });

  it('stop, pause, resume, restart and stop-all; stop-all is audited', async () => {
    t = await makeTestApp();
    const e = await hire();
    t.mock.script(e.id, [{ delayMs: 5000 }]);
    await t.inject('POST', `/api/employees/${e.id}/activate`, { input: 'x' });
    expect((await t.inject('POST', `/api/employees/${e.id}/stop`)).statusCode).toBe(200);
    expect(t.ctx.db.raw.prepare('SELECT status FROM sessions').get()).toEqual({ status: 'stopped' });
    expect((await t.inject('POST', `/api/employees/${e.id}/pause`)).json().status).toBe('paused');
    expect((await t.inject('POST', `/api/employees/${e.id}/resume`)).json().status).toBe('active');
    const old = t.ctx.db.raw.prepare('SELECT id FROM sessions').get() as any;
    const restarted = (await t.inject('POST', `/api/employees/${e.id}/restart`)).json();
    expect(restarted.id).not.toBe(old.id);
    const all = await t.inject('POST', '/api/stop-all');
    expect(all.statusCode).toBe(200);
    expect(all.json()).toEqual({ stopped: 0 });
    expect(t.ctx.db.raw.prepare("SELECT actor FROM audit_log WHERE action = 'stop_all'").get()).toEqual({ actor: 'ceo' });
    await t.ctx.orchestrator.onIdle();
  });

  it('routes require the token', async () => {
    t = await makeTestApp();
    const r = await t.app.inject({ method: 'POST', url: '/api/stop-all', headers: { host: '127.0.0.1:4317' } });
    expect(r.statusCode).toBe(401);
  });
});
