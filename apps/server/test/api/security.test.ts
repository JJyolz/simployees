import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from '../../src/config';
import { openContext, closeContext } from '../../src/context';
import { makeTestApp, TEST_PORT } from '../helpers/testApp';
import { waitFor } from '../helpers/waitFor';

let t: Awaited<ReturnType<typeof makeTestApp>>;
afterEach(async () => { await t?.close(); t = undefined as any; });
const host = `127.0.0.1:${TEST_PORT}`;

describe('local security', () => {
  it('rejects requests without a token', async () => {
    t = await makeTestApp();
    const r = await t.app.inject({ method: 'GET', url: '/api/employees', headers: { host } });
    expect(r.statusCode).toBe(401);
    const bad = await t.app.inject({ method: 'GET', url: '/api/employees', headers: { host, 'x-simployees-token': 'nope' } });
    expect(bad.statusCode).toBe(401);
  });

  it('rejects a foreign Host header', async () => {
    t = await makeTestApp();
    const r = await t.app.inject({ method: 'GET', url: '/api/health', headers: { host: 'evil.com:4317', 'x-simployees-token': t.token } });
    expect(r.statusCode).toBe(403);
    const ok = await t.app.inject({ method: 'GET', url: '/api/health', headers: { host: `localhost:${TEST_PORT}` } });
    expect(ok.statusCode).toBe(200);
  });

  it('rejects state-changing requests from a foreign Origin but allows localhost on any port', async () => {
    t = await makeTestApp();
    const body = { name: 'A', role: 'Engineer', provider: 'mock' };
    const h = (origin: string) => ({ host, 'x-simployees-token': t.token, origin });
    expect((await t.app.inject({ method: 'POST', url: '/api/employees', payload: body, headers: h('https://evil.com') })).statusCode).toBe(403);
    expect((await t.app.inject({ method: 'POST', url: '/api/employees', payload: body, headers: h('http://localhost:5173') })).statusCode).toBe(201);
  });

  it('percent-encoded paths cannot bypass the token gate', async () => {
    t = await makeTestApp();
    const h = { host };
    expect((await t.app.inject({ method: 'GET', url: '/%61pi/employees', headers: h })).statusCode).toBe(401);
    const post = await t.app.inject({ method: 'POST', url: '/%61pi/employees', headers: h, payload: { name: 'A', role: 'x', provider: 'mock' } });
    expect(post.statusCode).toBe(401);
    expect((await t.app.inject({ method: 'GET', url: '/api/unknown', headers: h })).statusCode).toBe(401);
    expect((t.ctx.db.raw.prepare('SELECT COUNT(*) c FROM employees').get() as { c: number }).c).toBe(0);
  });

  it('health needs no token and reveals nothing else', async () => {
    t = await makeTestApp();
    const r = await t.app.inject({ method: 'GET', url: '/api/health', headers: { host } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ ok: true });
  });

  it('errors use the standard shape', async () => {
    t = await makeTestApp();
    const r = await t.inject('GET', '/api/nope');
    expect(r.statusCode).toBe(404);
    expect(r.json().error.code).toBe('not_found');
  });

  it('keeps the same token across boots and never in events', async () => {
    t = await makeTestApp();
    const file = join(t.ctx.dataDir, '.local-token');
    expect(readFileSync(file, 'utf8')).toBe(t.token);
    expect(t.token).toMatch(/^[0-9a-f]{64}$/);
    t.ctx.bus.emit({ type: 'system.notice', payload: { note: `leaked ${t.token}` } });
    await t.inject('POST', '/api/employees', { name: `n-${t.token}`, role: 'x', provider: 'mock' });
    const stored = JSON.stringify(t.ctx.db.raw.prepare('SELECT payload FROM events').all());
    expect(stored).not.toContain(t.token);
    expect(stored).toContain('***');
    const again = await openContext(t.ctx.cfg);
    expect(again.token).toBe(t.token);
    await closeContext(again);
    expect(existsSync(file)).toBe(true);
  });

  it('loadConfig refuses non-loopback hosts', () => {
    expect(() => loadConfig({ SIMPLOYEES_HOST: '0.0.0.0' })).toThrow();
    expect(loadConfig({ SIMPLOYEES_HOST: '0.0.0.0', SIMPLOYEES_ALLOW_REMOTE: '1' }).host).toBe('0.0.0.0');
    const c = loadConfig({});
    expect(c.host).toBe('127.0.0.1');
    expect(c.port).toBe(4317);
  });
});


describe('websocket', () => {
  it('rejects /ws with a foreign Origin or Host, including via percent-encoding', async () => {
    t = await makeTestApp();
    const q = `token=${(t as any).token}`;
    await expect(t.app.injectWS(`/ws?${q}`, { headers: { host, origin: 'https://evil.com' } })).rejects.toThrow();
    await expect(t.app.injectWS(`/%77s?${q}`, { headers: { host, origin: 'https://evil.com' } })).rejects.toThrow();
    await expect(t.app.injectWS(`/ws?${q}`, { headers: { host: 'evil.com:4317' } })).rejects.toThrow();
  });

  const wsHeaders = () => ({ host });

  it('closes with 4401 on a bad token', async () => {
    t = await makeTestApp();
    const ws = await t.app.injectWS('/ws?token=bad', { headers: wsHeaders() });
    const code = await new Promise<number>((res) => ws.on('close', (c: number) => res(c)));
    expect(code).toBe(4401);
  });

  it('sends hello, replays since, then streams live events', async () => {
    t = await makeTestApp();
    t.ctx.bus.emit({ type: 'system.notice', payload: { n: 1 } });
    t.ctx.bus.emit({ type: 'system.notice', payload: { n: 2 } });
    const got: any[] = [];
    const ws = await t.app.injectWS(`/ws?token=${t.token}&since=1`, { headers: wsHeaders() }, {
      onInit: (w) => w.on('message', (m: Buffer) => got.push(JSON.parse(m.toString()))),
    });
    await waitFor(() => got.length >= 2);
    expect(got[0]).toEqual({ type: 'hello', seq: 2 });
    expect(got[1].seq).toBe(2);
    t.ctx.bus.emit({ type: 'system.notice', payload: { n: 3 } });
    await waitFor(() => got.length >= 3);
    expect(got[2].payload.n).toBe(3);
    const closed = new Promise((r) => ws.on('close', r));
    ws.close();
    await closed;
    t.ctx.bus.emit({ type: 'system.notice', payload: { n: 4 } });
    expect(got.length).toBe(3);
  });
});
