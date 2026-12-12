import { afterEach, describe, expect, it } from 'vitest';
import { AUTONOMIES } from '@simployees/shared';
import { createEmployee } from '../../src/org/repo';
import { evaluate, PROFILES, RISKS } from '../../src/tools/policy';
import { makeTestApp } from '../helpers/testApp';

let t: Awaited<ReturnType<typeof makeTestApp>>;
afterEach(async () => { await t?.close(); t = undefined as any; });

describe('permissions api', () => {
  it('the policy endpoint is the table in policy.ts', async () => {
    t = await makeTestApp();
    const r = (await t.inject('GET', '/api/permissions/policy')).json();
    expect(r.risks).toEqual([...RISKS]);
    expect(r.profiles).toEqual(PROFILES);
    expect(r.assistedAsks).toEqual(['write', 'exec']);
  });

  it('an employee\'s effective view equals evaluate() for every profile, autonomy and risk', async () => {
    t = await makeTestApp();
    const custom = { safe: 'allow', write: 'ask', network: 'bogus' };
    for (const permissionProfile of ['readonly', 'standard', 'builder', 'custom'] as const) {
      for (const autonomy of AUTONOMIES) {
        const e = createEmployee(t.ctx.db, { name: `${permissionProfile}-${autonomy}`, role: 'r', provider: 'mock', permissionProfile, autonomy, permissions: custom });
        const r = (await t.inject('GET', `/api/employees/${e.id}/permissions`)).json();
        for (const risk of RISKS) expect(r.decisions[risk], `${permissionProfile}/${autonomy}/${risk}`).toBe(evaluate(e, { risk }, undefined));
      }
    }
    expect((await t.inject('GET', '/api/employees/emp_nope/permissions')).statusCode).toBe(404);
  });

  it('counts queued activations per employee', async () => {
    t = await makeTestApp({ settings: { maxConcurrentAgents: 1 } });
    const e = createEmployee(t.ctx.db, { name: 'Q', role: 'r', provider: 'mock', autonomy: 'manual' });
    expect((await t.inject('GET', '/api/activations/queued')).json()).toEqual({});
    const ins = (status: string) => t.ctx.db.raw.prepare("INSERT INTO activations (id, employee_id, reason, status, created_at) VALUES (?, ?, 'manual', ?, ?)")
      .run(`act_${Math.random()}`, e.id, status, new Date().toISOString());
    ins('queued'); ins('queued'); ins('done');
    expect((await t.inject('GET', '/api/activations/queued')).json()).toEqual({ [e.id]: 2 });
  });
});
