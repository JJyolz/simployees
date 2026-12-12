import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { redact } from '../../src/events/redact';
import { readAnthropicKey, registerStoredSecrets, saveAnthropicKey } from '../../src/runtime/claude-sdk/secrets';
import { makeTestApp } from '../helpers/testApp';

let t: Awaited<ReturnType<typeof makeTestApp>>;
afterEach(async () => { await t?.close(); t = undefined as any; });

const KEY = 'sk-ant-api03-SECRETsecretSECRET-0123456789abcdef';

describe('Anthropic key in the secrets store', () => {
  it('PUT stores it in <dataDir>/secrets.json; no API response ever contains it; DELETE removes it', async () => {
    t = await makeTestApp();
    expect((await t.inject('GET', '/api/secrets/anthropic')).json()).toEqual({ configured: false, source: null });
    const put = await t.inject('PUT', '/api/secrets/anthropic', { apiKey: KEY });
    expect(put.statusCode).toBe(200);
    expect(put.body).not.toContain(KEY);
    expect(put.json()).toEqual({ configured: true, source: 'settings' });
    expect(readAnthropicKey(t.ctx.dataDir)).toBe(KEY);
    expect(JSON.parse(readFileSync(join(t.ctx.dataDir, 'secrets.json'), 'utf8'))).toMatchObject({ anthropic: { apiKey: KEY } });
    const get = await t.inject('GET', '/api/secrets/anthropic');
    expect(get.body).not.toContain(KEY);
    expect(get.json()).toEqual({ configured: true, source: 'settings' });
    // registered with redact() at once
    expect(redact(`x ${KEY} y`)).toBe('x *** y');
    const audit = t.ctx.db.raw.prepare("SELECT action, detail FROM audit_log WHERE action LIKE 'secret.%'").all() as { action: string; detail: string }[];
    expect(audit.map((a) => a.action)).toEqual(['secret.set']);
    expect(JSON.stringify(audit)).not.toContain(KEY);
    const del = await t.inject('DELETE', '/api/secrets/anthropic');
    expect(del.json()).toEqual({ configured: false, source: null });
    expect(readAnthropicKey(t.ctx.dataDir)).toBeUndefined();
  });

  it('rejects things that are not an Anthropic API key, without echoing them', async () => {
    t = await makeTestApp();
    for (const apiKey of ['', 'short', 'sk-openai-0123456789012345678901', `sk-ant-${'x'.repeat(20)} with space`, 42]) {
      const r = await t.inject('PUT', '/api/secrets/anthropic', { apiKey });
      expect(r.statusCode, String(apiKey)).toBe(400);
      if (typeof apiKey === 'string' && apiKey.length > 5) expect(r.body).not.toContain(apiKey);
    }
    expect((await t.inject('PUT', '/api/secrets/anthropic', { apiKey: KEY, extra: 1 })).statusCode).toBe(400);
    expect(existsSync(join(t.ctx.dataDir, 'secrets.json'))).toBe(false);
  });

  it('a saved key is registered with redact() when the server boots', async () => {
    t = await makeTestApp();
    const other = 'sk-ant-api03-BOOTboot-registered-0123456789';
    saveAnthropicKey(t.ctx.dataDir, other);
    registerStoredSecrets(t.ctx.dataDir);
    expect(redact(other)).toBe('***');
  });

  it('the providers list shows the change at once (health cache cleared)', async () => {
    t = await makeTestApp();
    await t.inject('GET', '/api/providers');
    let probes = 0;
    t.ctx.adapters.register({
      id: 'claude-sdk', label: 'Claude', capabilities: { resume: true, interrupt: true, usage: 'measured' },
      probe: async () => { probes++; return { available: !!readAnthropicKey(t.ctx.dataDir), detail: '' }; },
      runTurn: async () => { throw new Error('unused'); },
    });
    expect((await t.inject('GET', '/api/providers')).json().find((p: any) => p.id === 'claude-sdk').available).toBe(false);
    await t.inject('PUT', '/api/secrets/anthropic', { apiKey: KEY });
    expect((await t.inject('GET', '/api/providers')).json().find((p: any) => p.id === 'claude-sdk').available).toBe(true);
    expect(probes).toBe(2);
  });
});
