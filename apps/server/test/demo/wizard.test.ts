import { afterEach, describe, expect, it } from 'vitest';
import { switchMode } from '../../src/demo/mode';
import type { RuntimeAdapter } from '../../src/runtime/types';
import { makeTestApp } from '../helpers/testApp';

let t: Awaited<ReturnType<typeof makeTestApp>>;
afterEach(() => t.close());

const wizard = async () => (await t.inject('GET', '/api/wizard')).json() as { show: boolean; step: number; done: boolean };

const downMock: RuntimeAdapter = {
  id: 'mock', label: 'Mock (test)', capabilities: { resume: true, interrupt: true, usage: 'estimated' },
  probe: async () => ({ available: false, detail: 'mock is down' }),
  runTurn: async () => { throw new Error('unused'); },
};

describe('first-run wizard', () => {
  it('shows on first run and resumes at the saved step', async () => {
    t = await makeTestApp();
    expect(await wizard()).toEqual({ show: true, step: 1, done: false });
    expect((await t.inject('PATCH', '/api/company', { name: 'Acme' })).statusCode).toBe(200);
    const res = await t.inject('POST', '/api/wizard', { step: 2 });
    expect(res.statusCode).toBe(200);
    // a reload reads the same state back: the named company is still mid-wizard
    expect(await wizard()).toEqual({ show: true, step: 2, done: false });
    expect(((await t.inject('GET', '/api/settings')).json() as { wizardStep: number }).wizardStep).toBe(2);
  });

  it('needs an available provider before hiring and an employee before connecting a project', async () => {
    t = await makeTestApp();
    t.ctx.adapters.register(downMock);
    const blocked = await t.inject('POST', '/api/wizard', { step: 3 });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json()).toMatchObject({ error: { message: expect.stringContaining('No provider is available') } });
    expect((await wizard()).step).toBe(1);

    t.ctx.adapters.register(t.mock);
    expect((await t.inject('POST', '/api/wizard', { step: 3 })).statusCode).toBe(200);
    const noHire = await t.inject('POST', '/api/wizard', { step: 4 });
    expect(noHire.statusCode).toBe(409);
    expect(noHire.json()).toMatchObject({ error: { message: expect.stringContaining('Hire') } });
    await t.inject('POST', '/api/employees', { name: 'First', role: 'Engineer', provider: 'mock' });
    expect((await t.inject('POST', '/api/wizard', { step: 4 })).statusCode).toBe(200);
    expect((await t.inject('POST', '/api/wizard', { step: 6 })).statusCode).toBe(200);
    expect((await t.inject('POST', '/api/wizard', { done: true })).statusCode).toBe(200);
    expect(await wizard()).toMatchObject({ show: false, done: true });
  });

  it('does not show for an existing company or in demo mode, and can be reopened', async () => {
    t = await makeTestApp();
    await t.inject('PATCH', '/api/company', { name: 'Old Co' });
    await t.inject('POST', '/api/employees', { name: 'Ann', role: 'Engineer', provider: 'mock' });
    expect((await wizard()).show).toBe(false);
    expect((await t.inject('POST', '/api/wizard', { step: 1, done: false })).statusCode).toBe(200);
    // reopened from Settings: it shows again (a reload stays in the wizard) until finished
    expect(await wizard()).toEqual({ show: true, step: 1, done: false });

    const fresh = await makeTestApp();
    try {
      await switchMode(fresh.ctx, 'demo');
      expect(((await fresh.inject('GET', '/api/wizard')).json() as { show: boolean }).show).toBe(false);
      expect((await fresh.inject('POST', '/api/wizard', { step: 2 })).statusCode).toBe(409);
    } finally {
      await fresh.close();
    }
  });
});
