import { describe, expect, it } from 'vitest';
import type { Employee } from '@simployees/shared';
import { evaluate, evaluateAll } from '../../src/tools/policy';
import type { Risk } from '../../src/tools/registry';

const emp = (permissionProfile: Employee['permissionProfile'], autonomy: Employee['autonomy'] = 'autonomous', permissions = {}) =>
  ({ id: 'emp_x', permissionProfile, autonomy, permissions }) as Employee;
const row = (e: Employee) => (['safe', 'message', 'write', 'exec', 'network'] as Risk[]).map((risk) => evaluate(e, { risk }, {}));

describe('permission policy', () => {
  it('profiles map risks to decisions', () => {
    expect(row(emp('readonly'))).toEqual(['allow', 'allow', 'deny', 'deny', 'deny']);
    expect(row(emp('standard'))).toEqual(['allow', 'allow', 'ask', 'ask', 'deny']);
    expect(row(emp('builder'))).toEqual(['allow', 'allow', 'allow', 'ask', 'ask']);
  });

  it('assisted autonomy turns allow on write/exec into ask', () => {
    expect(row(emp('builder', 'assisted'))).toEqual(['allow', 'allow', 'ask', 'ask', 'ask']);
    expect(row(emp('custom', 'assisted', { safe: 'allow', message: 'allow', write: 'allow', exec: 'allow', network: 'allow' })))
      .toEqual(['allow', 'allow', 'ask', 'ask', 'allow']);
  });

  it('custom uses the per-risk map; every missing or invalid entry is deny', () => {
    expect(row(emp('custom', 'autonomous', { safe: 'allow', message: 'ask', write: 'allow', exec: 'deny', network: 'allow' })))
      .toEqual(['allow', 'ask', 'allow', 'deny', 'allow']);
    expect(row(emp('custom', 'autonomous', { safe: 'deny', write: 'yes please', exec: true })))
      .toEqual(['deny', 'deny', 'deny', 'deny', 'deny']);
    expect(row(emp('custom', 'autonomous', {}))).toEqual(['deny', 'deny', 'deny', 'deny', 'deny']);
  });

  it('evaluateAll: every risk must pass', () => {
    const e = emp('custom', 'autonomous', { exec: 'allow', network: 'ask' });
    expect(evaluateAll(e, ['exec'], {})).toBe('allow');
    expect(evaluateAll(e, ['exec', 'network'], {})).toBe('ask');
    expect(evaluateAll(emp('standard'), ['exec', 'network'], {})).toBe('deny');
  });
});
