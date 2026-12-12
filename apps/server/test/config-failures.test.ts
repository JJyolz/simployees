import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerErrors } from '../src/api/errors';
import { openDb } from '../src/db/db';
import { migrate } from '../src/db/migrate';
import { readAnthropicKey } from '../src/runtime/claude-sdk/secrets';
import { getSettings, updateSettings } from '../src/settings';
import { makeTestApp } from './helpers/testApp';

/** Task 25 wave A: R4, R5, R7, R9. */

let t: Awaited<ReturnType<typeof makeTestApp>> | undefined;
const dirs: string[] = [];
afterEach(async () => {
  await t?.close();
  t = undefined;
  vi.restoreAllMocks();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function fresh() { const db = openDb(':memory:'); migrate(db); return db; }
const store = (db: ReturnType<typeof fresh>, key: string, raw: string) =>
  db.raw.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, raw);

describe('R4: a corrupt or out-of-range stored setting falls back to its default', () => {
  it('bad JSON, out of range and unknown keys use the default for that key only, with one warning each', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const db = fresh();
    updateSettings(db, { maxStepsPerTurn: 7 });
    store(db, 'maxConcurrentAgents', '{oops');
    store(db, 'turnTimeoutMs', '-5');
    store(db, 'bogusKey', '1');
    const s = getSettings(db);
    expect(s.maxConcurrentAgents).toBe(1); // I-3: a concurrency-raising key fails closed
    expect(s.turnTimeoutMs).toBe(300000); // other keys: their default
    expect(s.maxStepsPerTurn).toBe(7); // a good key is kept
    getSettings(db); // not warned again
    const lines = warn.mock.calls.map((c) => String(c[0]));
    expect(lines).toHaveLength(3);
    expect(lines.join('\n')).toMatch(/maxConcurrentAgents/);
    expect(lines.join('\n')).toMatch(/turnTimeoutMs/);
    expect(lines.join('\n')).toMatch(/bogusKey/);
  });

  it('the app stays usable and PATCH /api/settings repairs the key', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    t = await makeTestApp();
    t.ctx.db.raw.prepare("UPDATE settings SET value = '{oops' WHERE key = 'defaultProvider'").run();
    t.ctx.db.raw.prepare("INSERT INTO settings (key, value) VALUES ('maxConcurrentAgents', '99') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
    expect((await t.inject('GET', '/api/bootstrap')).statusCode).toBe(200);
    const res = await t.inject('PATCH', '/api/settings', { maxConcurrentAgents: 3, defaultProvider: 'mock' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ maxConcurrentAgents: 3, defaultProvider: 'mock' });
    expect(t.ctx.db.raw.prepare("SELECT value FROM settings WHERE key = 'maxConcurrentAgents'").get()).toEqual({ value: '3' });
  });
});

describe('I-3: a damaged security-relevant setting fails closed and is shown', () => {
  it('commandAllowlist and the limits fall back to their most restrictive value; the damaged keys are listed until saved', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    t = await makeTestApp();
    updateSettings(t.ctx.db, { commandAllowlist: ['git'] });
    const bad = (k: string, v: string) => t!.ctx.db.raw.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);
    bad('commandAllowlist', '["git"');
    bad('maxActivationsPerEmployeePerHour', '"lots"');
    bad('meetingTimeoutMs', 'nope');
    const s = getSettings(t.ctx.db);
    expect(s.commandAllowlist).toEqual([]); // never the broader default (node, npx, python…)
    expect(s.maxActivationsPerEmployeePerHour).toBe(1);
    expect(s.meetingTimeoutMs).toBe(900000);
    const view = (await t.inject('GET', '/api/settings')).json();
    expect(view.damagedKeys.sort()).toEqual(['commandAllowlist', 'maxActivationsPerEmployeePerHour', 'meetingTimeoutMs']);
    expect((await t.inject('PATCH', '/api/settings', { commandAllowlist: ['git'] })).json().damagedKeys.sort()).toEqual(['maxActivationsPerEmployeePerHour', 'meetingTimeoutMs']);
    expect(getSettings(t.ctx.db).commandAllowlist).toEqual(['git']);
  });
});

describe('R5: an unhandled error is a generic internal_error and is logged redacted', () => {
  it('500 { code: internal_error }, and the console gets the redacted error', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const app = Fastify({ logger: false });
    registerErrors(app);
    app.get('/boom', async () => { throw new Error('boom with sk-ant-api03-abcdefghijklmnopqrstuvwxyz'); });
    const res = await app.inject({ method: 'GET', url: '/boom' });
    await app.close();
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: { code: 'internal_error', message: 'internal error' } });
    const logged = err.mock.calls.map((c) => c.map(String).join(' ')).join('\n');
    expect(logged).toContain('boom with');
    expect(logged).not.toContain('abcdefghijklmnop');
  });
});

describe('R7: a corrupt secrets.json gives a one-line error that names the file', () => {
  it('names the file and the fix', () => {
    const dir = mkdtempSync(join(tmpdir(), 'simployees-secrets-'));
    dirs.push(dir);
    writeFileSync(join(dir, 'secrets.json'), '{oops');
    let msg = '';
    try { readAnthropicKey(dir); } catch (e) { msg = (e as Error).message; }
    expect(msg).toContain(join(dir, 'secrets.json'));
    expect(msg).toMatch(/delete/i);
    expect(msg).not.toContain('\n');
  });
});

describe('R9: an Idempotency-Key reused with a different body is refused', () => {
  it('same key and body returns the first message; a different body is 409 idempotency_key_reuse', async () => {
    t = await makeTestApp();
    const a = (await t.inject('POST', '/api/employees', { name: 'Ada', role: 'r', provider: 'mock', autonomy: 'manual' })).json() as { id: string };
    const post = (body: string, extra: Record<string, unknown> = {}) => t!.app.inject({
      method: 'POST', url: '/api/messages', payload: { recipientId: a.id, type: 'chat', body, ...extra },
      headers: { host: '127.0.0.1:4317', 'x-simployees-token': t!.token, 'idempotency-key': 'k-1' },
    });
    const first = await post('dup?');
    expect(first.statusCode).toBe(201);
    const again = await post('dup?');
    expect(again.json().id).toBe(first.json().id);
    const other = await post('DIFFERENT body same key');
    expect(other.statusCode).toBe(409);
    expect(other.json().error.code).toBe('idempotency_key_reuse');
    expect(t.ctx.db.raw.prepare('SELECT body FROM messages WHERE recipient_id = ?').all(a.id)).toEqual([{ body: 'dup?' }]);
  });

  it('the same holds for an @mention fan-out and a channel post', async () => {
    t = await makeTestApp();
    await t.inject('POST', '/api/employees', { name: 'Ada', role: 'r', provider: 'mock', autonomy: 'manual' });
    const send = (payload: Record<string, unknown>, key: string) => t!.app.inject({
      method: 'POST', url: '/api/messages', payload, headers: { host: '127.0.0.1:4317', 'x-simployees-token': t!.token, 'idempotency-key': key },
    });
    expect((await send({ type: 'chat', body: '@Ada hello' }, 'k-fan')).statusCode).toBe(201);
    expect((await send({ type: 'chat', body: '@Ada hello' }, 'k-fan')).statusCode).toBe(201);
    expect((await send({ type: 'chat', body: '@Ada goodbye' }, 'k-fan')).json().error?.code).toBe('idempotency_key_reuse');
    const ch = (await t.inject('GET', '/api/channels')).json() as { id: string; kind: string }[];
    const company = ch.find((c) => c.kind === 'company')!;
    expect((await send({ channelId: company.id, type: 'chat', body: 'all hands' }, 'k-bc')).statusCode).toBe(201);
    expect((await send({ channelId: company.id, type: 'chat', body: 'all hands' }, 'k-bc')).statusCode).toBe(201);
    expect((await send({ channelId: company.id, type: 'chat', body: 'other' }, 'k-bc')).json().error?.code).toBe('idempotency_key_reuse');
  });
});
