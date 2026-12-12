import { afterEach, describe, expect, it } from 'vitest';
import { fast, toolKit, type T } from '../tools/setup';

let t: T;
afterEach(async () => { await t?.close(); t = undefined as any; });

const count = () => (t.ctx.db.raw.prepare('SELECT COUNT(*) n FROM employees').get() as { n: number }).n;
const audits = (action: string) => t.ctx.db.raw.prepare('SELECT detail FROM audit_log WHERE action = ?').all(action) as { detail: string }[];
const blocked = (r: { statusCode: number; json(): any }) => {
  expect(r.statusCode).toBe(409);
  expect(r.json().error.code).toBe('escalation_requires_confirmation');
  expect(r.json().error.reasons.length).toBeGreaterThan(0);
};

describe('server-enforced escalation confirmation', () => {
  it('hire: builder profile or an escalating template needs confirmEscalation', async () => {
    t = await fast();
    const base = { name: 'Vic', role: 'Builds', provider: 'mock' };
    blocked(await t.inject('POST', '/api/employees', { ...base, permissionProfile: 'builder' }));
    blocked(await t.inject('POST', '/api/employees', { ...base, templateId: 'backend_engineer' }));
    expect(count()).toBe(0);
    expect((await t.inject('POST', '/api/employees', { ...base, permissionProfile: 'standard' })).statusCode).toBe(201);
    const ok = await t.inject('POST', '/api/employees', { ...base, name: 'Vee', permissionProfile: 'builder', confirmEscalation: true });
    expect(ok.statusCode).toBe(201);
    expect(JSON.parse(audits('employee.hire').at(-1)!.detail).escalationsConfirmed[0]).toMatch(/Builder/);
  });

  it('PATCH: only changes that raise access need it; lowering does not', async () => {
    t = await fast();
    const a = toolKit(t).hire('Ada');
    blocked(await t.inject('PATCH', `/api/employees/${a.id}`, { autonomy: 'autonomous' }));
    blocked(await t.inject('PATCH', `/api/employees/${a.id}`, { permissionProfile: 'custom', permissions: { exec: 'allow' } }));
    expect((await t.inject('GET', `/api/employees/${a.id}`)).json()).toMatchObject({ autonomy: 'assisted', permissionProfile: 'standard' });
    expect((await t.inject('PATCH', `/api/employees/${a.id}`, { permissionProfile: 'readonly' })).statusCode).toBe(200);
    const ok = await t.inject('PATCH', `/api/employees/${a.id}`, { permissionProfile: 'builder', confirmEscalation: true });
    expect(ok.statusCode).toBe(200);
    expect(audits('employee.escalation_confirmed')).toHaveLength(1);
    // already builder: an unrelated edit is not a new escalation
    expect((await t.inject('PATCH', `/api/employees/${a.id}`, { title: 'Lead' })).statusCode).toBe(200);
    expect((await t.inject('PATCH', `/api/employees/${a.id}`, { permissionProfile: 'standard' })).statusCode).toBe(200);
    // a non-boolean flag is not a confirmation
    blocked(await t.inject('PATCH', `/api/employees/${a.id}`, { autonomy: 'autonomous', confirmEscalation: 'yes' }));
  });

  it('import and duplicate of an above-standard employee need it', async () => {
    t = await fast();
    const file = { name: 'Eve', role: 'Engineer', provider: 'mock', permissionProfile: 'builder' };
    blocked(await t.inject('POST', '/api/employees/import', { employee: file }));
    expect(count()).toBe(0);
    // a file cannot carry its own confirmation (C5b)
    expect((await t.inject('POST', '/api/employees/import', { employee: { ...file, confirmEscalation: true } })).statusCode).toBe(400);
    expect((await t.inject('POST', '/api/employees/import', { ...file, confirmEscalation: true })).statusCode).toBe(400);
    expect(count()).toBe(0);
    const eve = await t.inject('POST', '/api/employees/import', { employee: file, confirmEscalation: true });
    expect(eve.statusCode).toBe(201);
    expect(JSON.parse(audits('employee.import')[0]!.detail).escalationsConfirmed).toHaveLength(1);
    blocked(await t.inject('POST', `/api/employees/${eve.json().id}/duplicate`));
    expect(count()).toBe(1);
    expect((await t.inject('POST', `/api/employees/${eve.json().id}/duplicate`, { confirmEscalation: true })).statusCode).toBe(201);
    // a standard employee duplicates without it
    const plain = toolKit(t).hire('Pia');
    expect((await t.inject('POST', `/api/employees/${plain.id}/duplicate`)).statusCode).toBe(201);
  });

  it('the org-file import uses the same code, with its own confirm flag', async () => {
    t = await fast();
    const org = {
      version: 1, company: { name: 'Acme', instructions: '', budgetUsd: null }, departments: [],
      employees: [{ name: 'Rex', role: 'Builds', provider: 'mock', permissionProfile: 'builder' }], reporting: [],
    };
    const r = await t.inject('POST', '/api/org/import', { mode: 'merge', org });
    blocked(r);
    expect(count()).toBe(0);
    expect((await t.inject('POST', '/api/org/import', { mode: 'merge', org, confirm: true })).statusCode).toBe(200);
    expect(count()).toBe(1);
  });
});
