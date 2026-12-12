import { newEscalations, type AccessLevel } from '@simployees/shared';
import type { EmployeeView } from '../../lib/types';

/** The employee fields the Studio edits. */
export const STUDIO_FIELDS = [
  'name', 'title', 'role', 'instructions', 'provider', 'model', 'departmentId', 'managerId', 'avatar', 'permissionProfile', 'permissions',
  'autonomy', 'budgetUsd', 'maxOpenTasks', 'toolsDisabled', 'memoryEnabled', 'workingDir',
] as const;
export type StudioField = (typeof STUDIO_FIELDS)[number];
export type Draft = Partial<Pick<EmployeeView, StudioField>>;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Only the fields that differ from the saved employee, so a save never resets anything else. */
export function changedFields(e: EmployeeView, d: Draft): Draft {
  const out: Record<string, unknown> = {};
  for (const k of STUDIO_FIELDS) {
    // a budget must be above zero; "0" means no cap, and the server refuses a literal 0
    const v = k === 'budgetUsd' && typeof d[k] === 'number' && d[k] <= 0 ? null : d[k];
    if (v !== undefined && !same(v, e[k])) out[k] = v;
  }
  return out as Draft;
}

export const accessOf = (e: EmployeeView, d: Draft): AccessLevel => ({
  permissionProfile: d.permissionProfile ?? e.permissionProfile,
  autonomy: d.autonomy ?? e.autonomy,
  permissions: (d.permissions ?? e.permissions) as Record<string, unknown>,
});

/** What the unsaved changes add on top of the employee's current access (the confirm dialog lists these). */
export const draftEscalations = (e: EmployeeView, d: Draft) => newEscalations(accessOf(e, {}), accessOf(e, d));

export const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

/** Runtimes that can use MCP servers (the Claude adapter, Task 21). */
export const MCP_RUNTIMES: readonly string[] = ['claude-sdk'];
