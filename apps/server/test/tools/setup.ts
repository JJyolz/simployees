import type { NewEmployee, Settings } from '@simployees/shared';
import { createEmployee } from '../../src/org/repo';
import type { ToolOutcome } from '../../src/runtime/types';
import { makeTestApp } from '../helpers/testApp';

export type T = Awaited<ReturnType<typeof makeTestApp>>;

/** Small helpers shared by the tool tests. */
export function toolKit(t: T) {
  const hire = (name: string, extra: Partial<NewEmployee> = {}) =>
    createEmployee(t.ctx.db, { name, role: `${name} role`, provider: 'mock', ...extra });
  const call = (
    emp: ReturnType<typeof hire>, name: string, args: unknown, signal = new AbortController().signal,
  ): Promise<ToolOutcome> => {
    const session = t.ctx.orchestrator.startSession(emp.id);
    return t.ctx.orchestrator.toolHost.execute(emp, session, { id: 'call_t', name, args }, signal);
  };
  const events = (type?: string) => t.ctx.bus.since(0, 100000).filter((e) => !type || e.type === type);
  const auditRows = (action: string) =>
    t.ctx.db.raw.prepare('SELECT * FROM audit_log WHERE action = ?').all(action) as Record<string, any>[];
  const approvals = (status?: string) => (t.ctx.db.raw.prepare(
    status ? 'SELECT * FROM approvals WHERE status = ?' : 'SELECT * FROM approvals',
  ).all(...(status ? [status] : [])) as Record<string, any>[]);
  const sessionRow = (employeeId: string) =>
    t.ctx.db.raw.prepare('SELECT * FROM sessions WHERE employee_id = ? ORDER BY rowid DESC LIMIT 1').get(employeeId) as any;
  return { hire, call, events, auditRows, approvals, sessionRow };
}

export { waitFor } from '../helpers/waitFor';

export const fast = (s: Partial<Settings> = {}) => makeTestApp({ settings: s, orchestrator: { backoffMs: [10, 20] } });
