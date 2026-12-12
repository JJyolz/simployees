import type { Employee } from '@simployees/shared';
import type { AppContext } from '../context';
import { getCompany, getDepartment } from '../org/repo';
import type { RuntimeAdapter } from '../runtime/types';
import { getTask } from '../tasks/repo';
import type { Activation } from './sessions';

/**
 * P0 / C: paid spend against the budgets the CEO set.
 *
 * - Company, department and employee budgets count paid spend in the current UTC calendar month; they reset when the
 *   month changes. A task budget counts the task's whole life, across all of its turns and retries.
 * - An unset budget means no limit at that level.
 * - Before a paid turn starts, each budget that applies has `cap - spent - held`, where `held` is the allowance of the
 *   paid turns running now. The turn may spend the smallest of these; that amount is held while it runs and passed to
 *   the provider as its per-turn cap. If nothing is left but running turns hold some, the turn waits for them; if the
 *   budget is used up, it is refused with the reason.
 * - A paid turn whose cost the provider did not report counts its whole allowance as spent (also after a crash).
 * - The provider enforces the per-turn cap by its own cost estimate (Claude: `maxBudgetUsd`), checked between model
 *   steps, so one step can go over it. Simployees records the real cost afterwards and holds later work to what is left.
 *   This bounds spend; it is not a hard guarantee to the cent.
 * - Local models (no `billing` capability) cost nothing and are never held by budgets.
 */

/** Less than this is not worth a turn: treated as used up. */
export const MIN_TURN_USD = 0.01;

export type SpendPlan =
  | { kind: 'free' }
  | { kind: 'run'; capUsd?: number }
  | { kind: 'wait' }
  | { kind: 'refuse'; scope: 'employee' | 'department' | 'company' | 'task' | 'provider'; reason: string };

export const monthStart = (at = new Date()) => new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1)).toISOString();

interface Scope { scope: 'employee' | 'department' | 'company' | 'task'; label: string; cap: number; spent: number; held: number }

const num = (r: unknown) => Number((r as { v: number | null } | undefined)?.v ?? 0);

export function planSpend(ctx: AppContext, emp: Employee, act: Activation, adapter: RuntimeAdapter | undefined): SpendPlan {
  const billing = adapter?.capabilities.billing;
  if (!billing) return { kind: 'free' };
  const { db } = ctx;
  const since = monthStart();
  const scopes: Scope[] = [];
  const running = "a.status = 'running' AND a.reserved_usd IS NOT NULL";

  if (emp.budgetUsd != null) {
    scopes.push({
      scope: 'employee', label: `${emp.name}'s monthly budget`, cap: emp.budgetUsd,
      spent: num(db.raw.prepare('SELECT SUM(cost_usd) AS v FROM usage WHERE employee_id = ? AND ts >= ?').get(emp.id, since)),
      held: num(db.raw.prepare(`SELECT SUM(a.reserved_usd) AS v FROM activations a WHERE ${running} AND a.employee_id = ?`).get(emp.id)),
    });
  }
  const dep = emp.departmentId ? getDepartment(db, emp.departmentId) : undefined;
  if (dep?.budgetUsd != null) {
    scopes.push({
      scope: 'department', label: `the ${dep.name} department's monthly budget`, cap: dep.budgetUsd,
      spent: num(db.raw.prepare('SELECT SUM(u.cost_usd) AS v FROM usage u JOIN employees e ON e.id = u.employee_id WHERE e.department_id = ? AND u.ts >= ?').get(dep.id, since)),
      held: num(db.raw.prepare(`SELECT SUM(a.reserved_usd) AS v FROM activations a JOIN employees e ON e.id = a.employee_id WHERE ${running} AND e.department_id = ?`).get(dep.id)),
    });
  }
  const company = getCompany(db);
  if (company.budgetUsd != null) {
    scopes.push({
      scope: 'company', label: 'the company monthly budget', cap: company.budgetUsd,
      spent: num(db.raw.prepare('SELECT SUM(cost_usd) AS v FROM usage WHERE ts >= ?').get(since)),
      held: num(db.raw.prepare(`SELECT SUM(a.reserved_usd) AS v FROM activations a WHERE ${running}`).get()),
    });
  }
  const task = act.refType === 'task' && act.refId ? getTask(db, act.refId) : undefined;
  if (task?.budgetUsd != null) {
    scopes.push({
      scope: 'task', label: `the budget of task "${task.title}"`, cap: task.budgetUsd,
      spent: num(db.raw.prepare("SELECT SUM(u.cost_usd) AS v FROM usage u JOIN activations a ON a.id = u.activation_id WHERE a.ref_type = 'task' AND a.ref_id = ?").get(task.id)),
      held: num(db.raw.prepare(`SELECT SUM(a.reserved_usd) AS v FROM activations a WHERE ${running} AND a.ref_type = 'task' AND a.ref_id = ?`).get(task.id)),
    });
  }
  if (!scopes.length) return { kind: 'run' };
  if (billing !== 'per_turn_cap') {
    return {
      kind: 'refuse', scope: 'provider',
      reason: `${emp.name}'s turn was not started: ${adapter!.label} cannot cap what one turn spends, so Simployees does not start it while a budget applies (${scopes[0]!.label}). Give ${emp.name} a local model, or remove that budget.`,
    };
  }
  let cap = Infinity;
  for (const s of scopes) {
    const left = round(s.cap - s.spent - s.held);
    if (left >= MIN_TURN_USD) { cap = Math.min(cap, left); continue; }
    if (s.held > 0 && round(s.cap - s.spent) >= MIN_TURN_USD) return { kind: 'wait' };
    return {
      kind: 'refuse', scope: s.scope,
      reason: `${emp.name}'s turn was not started: ${s.label} ($${s.cap}) is used up ($${round(s.spent)} spent${s.scope === 'task' ? '' : ' this month'}). Raise the budget to continue${s.scope === 'task' ? '' : ', or wait for next month'}.`,
    };
  }
  return { kind: 'run', capUsd: cap };
}

const round = (n: number) => Math.round(n * 1e6) / 1e6;
