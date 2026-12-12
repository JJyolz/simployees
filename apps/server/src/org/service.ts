import { type Company, type Department, type Employee } from '@simployees/shared';
import { ApiError, invalid, notFound } from '../api/errors';
import type { AppContext } from '../context';
import { audit } from '../events/audit';
import {
  anyDepartment, archiveDepartmentRow, createDepartment, getCompany, getDepartment, getEmployee, listDepartments,
  listEmployees, updateCompany, updateDepartment, updateEmployee,
  type DepartmentPatch,
} from './repo';
import { exportOrg, importOrg, type ImportOptions, type OrgExport, type ImportSummary } from './exchange';
import { channelMembers, insertChannel } from '../messaging/repo';

type OrgEvent = Parameters<AppContext['bus']['emit']>[0];

export interface Team { id: string; name: string; projectId: string | null; members: string[]; createdAt: string; archivedAt: string | null }

const isUnique = (e: unknown) => /UNIQUE/i.test(String((e as Error)?.message));
const dupName = () => new ApiError(409, 'conflict', 'a department with that name exists');
const diff = <T extends object>(old: T, next: T): Record<string, { old: unknown; new: unknown }> => {
  const out: Record<string, { old: unknown; new: unknown }> = {};
  for (const k of Object.keys(next) as (keyof T & string)[]) {
    if (JSON.stringify(old[k]) !== JSON.stringify(next[k])) out[k] = { old: old[k], new: next[k] };
  }
  return out;
};

/**
 * The one place the organisation changes: departments, reporting lines, budgets, teams, export and import.
 * Every mutation is validated here, audited as the CEO and announced on the event bus. Setting a manager
 * (of a department or of an employee) never changes anyone's permissions.
 */
export class OrgService {
  constructor(private ctx: AppContext) {}
  private get db() { return this.ctx.db; }

  // ---- checks (no writes) -------------------------------------------------------------------

  /** Throws a 400 unless `managerId` may become the manager of `employeeId`. */
  checkReportsTo(employeeId: string, managerId: string | null): void {
    if (managerId === null) return;
    if (managerId === employeeId) throw invalid('an employee cannot manage themselves');
    const m = getEmployee(this.db, managerId);
    if (!m) throw invalid('managerId does not exist');
    if (m.status === 'archived') throw invalid('managerId is archived');
    const seen = new Set<string>();
    for (let cur: string | null = managerId; cur && !seen.has(cur); cur = getEmployee(this.db, cur)?.managerId ?? null) {
      if (cur === employeeId) throw invalid('that would create a reporting loop');
      seen.add(cur);
    }
  }

  checkParent(depId: string | null, parentId: string | null): void {
    if (parentId === null) return;
    const p = anyDepartment(this.db, parentId);
    if (!p || p.archivedAt) throw invalid('parentId does not exist');
    const seen = new Set<string>();
    for (let cur: string | null = parentId; cur && !seen.has(cur); cur = anyDepartment(this.db, cur)?.parentId ?? null) {
      if (cur === depId) throw invalid('that would create a department loop');
      seen.add(cur);
    }
  }

  checkDepartmentManager(managerId: string | null): void {
    if (managerId === null) return;
    const m = getEmployee(this.db, managerId);
    if (!m) throw invalid('managerId does not exist');
    if (m.status === 'archived') throw invalid('a department manager cannot be archived');
  }

  private mustDepartment(id: string): Department {
    return getDepartment(this.db, id) ?? (() => { throw notFound('department'); })();
  }
  private checkDepartmentExists(id: string | null): void {
    if (id !== null && !getDepartment(this.db, id)) throw invalid('departmentId does not exist');
  }

  // ---- departments --------------------------------------------------------------------------

  private checkNameFree(name: string, exceptId: string | null): void {
    const n = name.trim().toLowerCase();
    if (listDepartments(this.db).some((d) => d.id !== exceptId && d.name.trim().toLowerCase() === n)) throw dupName();
  }

  createDepartment(input: { name: string; description?: string; parentId?: string }): Department {
    this.checkParent(null, input.parentId ?? null);
    this.checkNameFree(input.name, null);
    let d: Department;
    try { d = createDepartment(this.db, input); } catch (e) { throw isUnique(e) ? dupName() : e; }
    this.ctx.bus.emit({ type: 'department.created', payload: { id: d.id, name: d.name } });
    audit(this.db, 'ceo', 'department.create', d.id, { name: d.name });
    return d;
  }

  updateDepartment(id: string, patch: DepartmentPatch): Department {
    const old = this.mustDepartment(id);
    if (patch.parentId !== undefined) this.checkParent(id, patch.parentId);
    if (patch.managerId !== undefined) this.checkDepartmentManager(patch.managerId);
    if (patch.name !== undefined) this.checkNameFree(patch.name, id);
    let d: Department;
    try { d = updateDepartment(this.db, id, patch); } catch (e) { throw isUnique(e) ? dupName() : e; }
    const changed = Object.keys(diff(old, d));
    if (changed.length) {
      this.ctx.bus.emit({ type: 'department.updated', payload: { id, changed } });
      audit(this.db, 'ceo', 'department.update', id, { old, new: d });
    }
    return d;
  }

  renameDepartment(id: string, name: string): Department { return this.updateDepartment(id, { name }); }
  setManager(depId: string, empId: string | null): Department { return this.updateDepartment(depId, { managerId: empId }); }

  setInstructions(scope: 'company' | 'department', id: string, text: string): void {
    if (scope === 'company') this.updateCompany({ instructions: text });
    else this.updateDepartment(id, { instructions: text });
  }

  setBudget(scope: 'company' | 'department', id: string, usd: number | null): void {
    if (usd !== null && !(usd >= 0)) throw invalid('budget must be zero or more');
    if (scope === 'company') this.updateCompany({ budgetUsd: usd });
    else this.updateDepartment(id, { budgetUsd: usd });
  }

  /** Budgets are stored and shown only; nothing enforces them for local models (Claude spend comes later). */
  updateCompany(patch: Partial<Pick<Company, 'name' | 'instructions' | 'budgetUsd'>>): Company {
    const old = getCompany(this.db);
    const next = updateCompany(this.db, patch);
    const changes = diff(old, next);
    if (Object.keys(changes).length) {
      this.ctx.bus.emit({ type: 'org.updated', payload: { scope: 'company', changed: Object.keys(changes) } });
      audit(this.db, 'ceo', 'company.update', 'company', changes);
    }
    return next;
  }

  /** Moves every active member to `moveTo` first when the department is not empty, then archives it. */
  archiveDepartment(depId: string, opts: { moveTo?: string } = {}): Department {
    const dep = this.mustDepartment(depId);
    const members = listEmployees(this.db).filter((e) => e.departmentId === depId);
    if (opts.moveTo !== undefined) {
      if (opts.moveTo === depId) throw invalid('moveTo must be a different department');
      this.checkDepartmentExists(opts.moveTo);
    } else if (members.length) {
      throw new ApiError(409, 'conflict', `${dep.name} has ${members.length} ${members.length === 1 ? 'employee' : 'employees'}; choose a department to move them to`);
    }
    const events: OrgEvent[] = [];
    this.db.tx(() => {
      if (opts.moveTo !== undefined) for (const m of members) this.moveRaw(m.id, opts.moveTo, events);
      // sub-departments move up one level instead of pointing at an archived parent
      for (const c of listDepartments(this.db).filter((x) => x.parentId === depId)) {
        updateDepartment(this.db, c.id, { parentId: dep.parentId });
        audit(this.db, 'ceo', 'department.update', c.id, { reason: 'parent archived', parentId: { old: depId, new: dep.parentId } });
        events.push({ type: 'department.updated', payload: { id: c.id, changed: ['parentId'] } });
      }
      archiveDepartmentRow(this.db, depId);
      audit(this.db, 'ceo', 'department.archive', depId, { name: dep.name, moved: members.length, moveTo: opts.moveTo ?? null });
    });
    for (const e of events) this.ctx.bus.emit(e);
    this.ctx.bus.emit({ type: 'department.archived', payload: { id: depId, name: dep.name } });
    return dep;
  }

  // ---- employees ----------------------------------------------------------------------------

  setReportsTo(empId: string, managerId: string | null): Employee {
    const old = this.mustEmployee(empId);
    this.checkReportsTo(empId, managerId);
    if (old.managerId === managerId) return old;
    const next = updateEmployee(this.db, empId, { managerId });
    this.ctx.bus.emit({ type: 'employee.updated', employeeId: empId, payload: { changed: ['managerId'] } });
    audit(this.db, 'ceo', 'org.reports_to', empId, { old: old.managerId, new: managerId });
    return next;
  }

  /** Writes and audits a move; the event is returned so callers inside a transaction emit after the commit. */
  private moveRaw(empId: string, depId: string | null, events: OrgEvent[]): Employee {
    const old = this.mustEmployee(empId);
    if (old.status === 'archived') throw new ApiError(409, 'conflict', 'employee is archived');
    this.checkDepartmentExists(depId);
    if (old.departmentId === depId) return old;
    const next = updateEmployee(this.db, empId, { departmentId: depId });
    events.push({ type: 'employee.updated', employeeId: empId, payload: { changed: ['departmentId'] } });
    audit(this.db, 'ceo', 'org.move', empId, { old: old.departmentId, new: depId });
    return next;
  }

  moveEmployee(empId: string, depId: string | null): Employee {
    return this.moveEmployees([empId], depId)[0]!;
  }

  moveEmployees(empIds: string[], depId: string | null): Employee[] {
    this.checkDepartmentExists(depId);
    const events: OrgEvent[] = [];
    const out = this.db.tx(() => empIds.map((id) => this.moveRaw(id, depId, events)));
    for (const e of events) this.ctx.bus.emit(e);
    return out;
  }

  /**
   * A CEO edit of an employee. Reporting lines and departments are checked here (REST PATCH and the org chart
   * share the rules); archiving also stops the employee's running and queued work.
   */
  async patchEmployee(id: string, patch: Partial<Omit<Employee, 'id' | 'createdAt' | 'updatedAt'>>) {
    const old = this.mustEmployee(id);
    if (patch.departmentId) this.checkDepartmentExists(patch.departmentId);
    if (patch.managerId !== undefined) this.checkReportsTo(id, patch.managerId);
    const next = updateEmployee(this.db, id, patch);
    const changes = Object.fromEntries(Object.entries(diff(old as Employee, next)).filter(([k]) => k in patch));
    if (Object.keys(changes).length) {
      const type = changes.status && next.status === 'archived' ? 'employee.archived' : 'employee.updated';
      this.ctx.bus.emit({ type, employeeId: id, payload: { changed: Object.keys(changes) } });
      audit(this.db, 'ceo', 'employee.update', id, changes);
    }
    if (old.status !== 'archived' && next.status === 'archived') this.releaseManagedDepartments(id);
    if (old.status !== 'archived' && next.status === 'archived') await this.ctx.orchestrator.stopEmployee(id, 'employee archived');
    return { old, next, changes };
  }

  /**
   * Archives (idempotent), stops their work and removes them as manager of any department. Employees who
   * reported to them keep that managerId, but an archived manager is treated as absent: the chart hangs
   * them off the CEO, and a new manager can be chosen at any time.
   */
  async archiveEmployee(id: string): Promise<Employee> {
    const e = this.mustEmployee(id);
    if (e.status === 'archived') return e;
    const next = updateEmployee(this.db, id, { status: 'archived' });
    this.ctx.bus.emit({ type: 'employee.archived', employeeId: id, payload: { name: e.name } });
    audit(this.db, 'ceo', 'employee.archive', id, { name: e.name });
    this.releaseManagedDepartments(id);
    await this.ctx.orchestrator.stopEmployee(id, 'employee archived');
    return next;
  }

  private releaseManagedDepartments(empId: string): void {
    for (const d of listDepartments(this.db).filter((x) => x.managerId === empId)) {
      updateDepartment(this.db, d.id, { managerId: null });
      audit(this.db, 'ceo', 'department.update', d.id, { reason: 'manager archived', managerId: { old: empId, new: null } });
      this.ctx.bus.emit({ type: 'department.updated', payload: { id: d.id, changed: ['managerId'] } });
    }
  }

  private mustEmployee(id: string): Employee {
    return getEmployee(this.db, id) ?? (() => { throw notFound('employee'); })();
  }

  // ---- teams (temporary: a group channel, optionally tied to a project) ---------------------

  createTeam(name: string, memberIds: string[], projectId?: string): Team {
    const clean = name.trim();
    if (!clean) throw invalid('team name required');
    const ids = [...new Set(memberIds)];
    for (const id of ids) {
      const e = getEmployee(this.db, id);
      if (!e || e.status === 'archived') throw invalid(`employee ${id} does not exist`);
    }
    if (projectId && !this.db.raw.prepare('SELECT 1 FROM projects WHERE id = ?').get(projectId)) throw invalid('projectId does not exist');
    if (this.db.raw.prepare('SELECT 1 FROM channels WHERE name = ?').get(clean)) throw new ApiError(409, 'conflict', 'a channel with that name exists');
    const ch = this.db.tx(() => {
      const c = insertChannel(this.db, clean, 'group', projectId ?? null, ids);
      if (projectId) {
        const add = this.db.raw.prepare("INSERT OR IGNORE INTO project_members (project_id, employee_id, role) VALUES (?, ?, 'member')");
        for (const id of ids) add.run(projectId, id);
      }
      audit(this.db, 'ceo', 'team.create', c.id, { name: clean, members: ids, projectId: projectId ?? null });
      return c;
    });
    this.ctx.bus.emit({ type: 'org.updated', payload: { scope: 'team', id: ch.id } });
    return { id: ch.id, name: clean, projectId: projectId ?? null, members: ids, createdAt: ch.createdAt, archivedAt: null };
  }

  listTeams(opts: { includeArchived?: boolean } = {}): Team[] {
    const rows = this.db.raw.prepare("SELECT * FROM channels WHERE kind = 'group' ORDER BY created_at, rowid").all() as Record<string, string | null>[];
    return rows.filter((r) => opts.includeArchived || !r.archived_at).map((r) => ({
      id: r.id!, name: r.name!, projectId: r.ref_id ?? null, members: channelMembers(this.db, r.id!), createdAt: r.created_at!, archivedAt: r.archived_at ?? null,
    }));
  }

  archiveTeam(id: string): Team {
    const team = this.listTeams({ includeArchived: true }).find((t) => t.id === id);
    if (!team) throw notFound('team');
    if (!team.archivedAt) {
      const ts = new Date().toISOString();
      this.db.raw.prepare('UPDATE channels SET archived_at = ? WHERE id = ?').run(ts, id);
      audit(this.db, 'ceo', 'team.archive', id, { name: team.name });
      this.ctx.bus.emit({ type: 'org.updated', payload: { scope: 'team', id } });
      team.archivedAt = ts;
    }
    return team;
  }

  // ---- export / import ----------------------------------------------------------------------

  exportOrg(): OrgExport { return exportOrg(this.ctx); }
  importOrg(json: unknown, opts: ImportOptions): ImportSummary { return importOrg(this.ctx, this, json, opts); }
}
