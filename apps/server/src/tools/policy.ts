import type { Employee } from '@simployees/shared';
import type { Risk } from './registry';

export type Decision = 'allow' | 'ask' | 'deny';

export const RISKS: readonly Risk[] = ['safe', 'message', 'write', 'exec', 'network'];
/** `assisted` autonomy turns an `allow` on these risks into `ask`. */
export const ASSISTED_ASKS: readonly Risk[] = ['write', 'exec'];

export const PROFILES: Record<'readonly' | 'standard' | 'builder', Record<Risk, Decision>> = {
  readonly: { safe: 'allow', message: 'allow', write: 'deny', exec: 'deny', network: 'deny' },
  standard: { safe: 'allow', message: 'allow', write: 'ask', exec: 'ask', network: 'deny' },
  builder: { safe: 'allow', message: 'allow', write: 'allow', exec: 'ask', network: 'ask' },
};
const DECISIONS = new Set<unknown>(['allow', 'ask', 'deny']);

/** All risks of a call must pass: any deny → deny, else any ask → ask, else allow. */
export function evaluateAll(employee: Employee, risks: Risk[], args: unknown): Decision {
  const ds = risks.map((risk) => evaluate(employee, { risk }, args));
  return ds.includes('deny') ? 'deny' : ds.includes('ask') ? 'ask' : 'allow';
}

/**
 * What the employee's permissions say about a tool call. `custom` reads a per-risk map from
 * `employees.permissions`; a missing or invalid entry is `deny`.
 * `assisted` autonomy turns every `allow` on write/exec into `ask`.
 */
export function evaluate(employee: Employee, tool: { risk: Risk }, _args: unknown): Decision {
  const { risk } = tool;
  let d: Decision;
  if (employee.permissionProfile === 'custom') {
    const v = (employee.permissions ?? {})[risk];
    d = DECISIONS.has(v) ? (v as Decision) : 'deny';
  } else {
    d = (PROFILES[employee.permissionProfile] ?? PROFILES.readonly)[risk];
  }
  if (d === 'allow' && employee.autonomy === 'assisted' && ASSISTED_ASKS.includes(risk)) d = 'ask';
  return d;
}

/** What the employee's permissions decide for every risk, by the same `evaluate` the tool host uses. */
export function effectivePermissions(employee: Employee): Record<Risk, Decision> {
  return Object.fromEntries(RISKS.map((risk) => [risk, evaluate(employee, { risk }, undefined)])) as Record<Risk, Decision>;
}
