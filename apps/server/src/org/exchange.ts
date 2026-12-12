import { z } from 'zod';
import { NewEmployeeSchema } from '@simployees/shared';
import { ApiError, invalid } from '../api/errors';
import type { AppContext } from '../context';
import { audit } from '../events/audit';
import { redact } from '../events/redact';
import {
  archiveDepartmentRow, createDepartment, createEmployee, getCompany, getEmployee, listDepartments, listEmployees,
  updateCompany, updateDepartment, updateEmployee,
} from './repo';
import type { OrgService } from './service';

const Dep = z.object({
  name: z.string().trim().min(1).max(60), description: z.string().default(''), instructions: z.string().default(''),
  budgetUsd: z.number().nonnegative().nullable().default(null), color: z.string().nullable().default(null),
  parent: z.string().nullable().default(null), manager: z.string().nullable().default(null),
}).strict();

// A working directory is a path on this machine; it never travels in a file.
const Emp = NewEmployeeSchema.omit({ departmentId: true, managerId: true, simulated: true, status: true, workingDir: true }).extend({
  ref: z.string().min(1).max(80).optional(),
  department: z.string().nullable().default(null),
  status: z.enum(['active', 'paused']).default('active'),
  // files from builds before migration 015 wrote 0 for "no budget"
  budgetUsd: z.preprocess((v) => (v === 0 ? null : v), NewEmployeeSchema.shape.budgetUsd),
}).strict();

/** The exported file. Departments and employees refer to each other by name (employees by `ref`), never by id. */
export const OrgSchema = z.object({
  version: z.literal(1),
  company: z.object({ name: z.string().min(1), instructions: z.string(), budgetUsd: z.number().nonnegative().nullable() }).strict(),
  departments: z.array(Dep).max(500),
  employees: z.array(Emp).max(2000),
  reporting: z.array(z.object({ employee: z.string(), manager: z.string() }).strict()).max(2000),
}).strict();
export type OrgExport = z.infer<typeof OrgSchema>;

export interface ImportOptions { mode: 'merge' | 'replace'; confirm?: boolean; dryRun?: boolean }
const norm = (s: string) => s.trim().toLowerCase();

export interface Escalation { employee: string; ref: string; permissionProfile: string; autonomy: string; reasons: string[] }
export interface ImportSummary {
  mode: 'merge' | 'replace'; companyChanged: boolean;
  departmentsToAdd: string[]; employeesToAdd: string[];
  /** Merge only: matched by name (case and spaces ignored); these keep their own settings, the file's values are ignored. */
  departmentsKept: string[]; employeesKept: string[]; departmentsArchived: number; employeesArchived: number;
  reportingUpdates: number; escalations: Escalation[]; needsConfirm: boolean;
}

export function exportOrg(ctx: AppContext): OrgExport {
  const { db } = ctx;
  const c = getCompany(db);
  const emps = listEmployees(db);
  const refs = new Map<string, string>();
  const used = new Set<string>();
  for (const e of emps) {
    let ref = e.name;
    for (let n = 2; used.has(ref); n++) ref = `${e.name} #${n}`;
    used.add(ref);
    refs.set(e.id, ref);
  }
  const deps = listDepartments(db);
  const depName = new Map(deps.map((d) => [d.id, d.name]));
  const out: OrgExport = {
    version: 1,
    company: { name: c.name, instructions: c.instructions, budgetUsd: c.budgetUsd },
    departments: deps.map((d) => ({
      name: d.name, description: d.description, instructions: d.instructions, budgetUsd: d.budgetUsd, color: d.color,
      parent: d.parentId ? depName.get(d.parentId) ?? null : null, manager: d.managerId ? refs.get(d.managerId) ?? null : null,
    })),
    employees: emps.map((e) => ({
      ref: refs.get(e.id)!, name: e.name, title: e.title, role: e.role, department: e.departmentId ? depName.get(e.departmentId) ?? null : null,
      provider: e.provider, model: e.model, instructions: e.instructions, avatar: e.avatar,
      permissionProfile: e.permissionProfile, permissions: e.permissions, autonomy: e.autonomy,
      budgetUsd: e.budgetUsd, maxOpenTasks: e.maxOpenTasks, status: e.status === 'paused' ? 'paused' : 'active',
      toolsDisabled: e.toolsDisabled, memoryEnabled: e.memoryEnabled,
    })),
    reporting: emps.filter((e) => e.managerId && refs.has(e.managerId)).map((e) => ({ employee: refs.get(e.id)!, manager: refs.get(e.managerId!)! })),
  };
  return redact(out) as OrgExport;
}

function escalation(e: { name: string; ref?: string; permissionProfile: string; autonomy: string }): Escalation | null {
  const reasons: string[] = [];
  if (e.permissionProfile !== 'readonly' && e.permissionProfile !== 'standard') reasons.push(`permission profile "${e.permissionProfile}" is above standard`);
  if (e.autonomy === 'autonomous') reasons.push('autonomy "autonomous"');
  return reasons.length ? { employee: e.name, ref: e.ref ?? e.name, permissionProfile: e.permissionProfile, autonomy: e.autonomy, reasons } : null;
}

class Preview { constructor(public summary: ImportSummary) {} }

/**
 * Applies (or, with dryRun, only describes) an import inside one transaction, so the preview is exactly
 * what the import would do, a bad file changes nothing, and nothing is emitted until it succeeded.
 */
export function importOrg(ctx: AppContext, svc: OrgService, json: unknown, opts: ImportOptions): ImportSummary {
  const org = OrgSchema.parse(json);
  const { db } = ctx;
  try {
    const summary = db.tx(() => {
      const s = apply(ctx, svc, org, opts.mode);
      s.needsConfirm = s.escalations.length > 0;
      if (opts.dryRun) throw new Preview(s);
      if (s.needsConfirm && !opts.confirm) {
        // same code as the single-employee routes (org/escalation.ts); this route's flag is `confirm`
        throw new ApiError(409, 'escalation_requires_confirmation', `${s.escalations.length} imported ${s.escalations.length === 1 ? 'employee gets' : 'employees get'} above-standard access; review them and confirm`,
          { reasons: s.escalations.map((e) => `${e.employee}: ${e.reasons.join(', ')}`) });
      }
      audit(db, 'ceo', 'org.import', 'company', { mode: opts.mode, departments: s.departmentsToAdd.length, employees: s.employeesToAdd.length, reporting: s.reportingUpdates });
      for (const e of s.escalations) audit(db, 'ceo', 'org.import.escalation', e.employee, { ...e });
      return s;
    });
    ctx.bus.emit({ type: 'org.updated', payload: { scope: 'import', mode: opts.mode } });
    return summary;
  } catch (e) {
    if (e instanceof Preview) return e.summary;
    throw e;
  }
}

function apply(ctx: AppContext, svc: OrgService, org: OrgExport, mode: 'merge' | 'replace'): ImportSummary {
  const { db } = ctx;
  const summary: ImportSummary = {
    mode, companyChanged: false, departmentsToAdd: [], employeesToAdd: [], departmentsKept: [], employeesKept: [], departmentsArchived: 0, employeesArchived: 0,
    reportingUpdates: 0, escalations: [], needsConfirm: false,
  };
  if (mode === 'replace') {
    const busy = db.raw.prepare(
      `SELECT (SELECT COUNT(*) FROM activations WHERE status IN ('queued','running'))
            + (SELECT COUNT(*) FROM sessions WHERE status IN ('running','waiting_approval')) AS n`,
    ).get() as { n: number };
    if (busy.n > 0) throw new ApiError(409, 'conflict', 'work is running or queued; stop it before replacing the organisation');
    for (const e of listEmployees(db)) { updateEmployee(db, e.id, { status: 'archived' }); summary.employeesArchived++; }
    for (const d of listDepartments(db)) { archiveDepartmentRow(db, d.id); summary.departmentsArchived++; }
    updateCompany(db, org.company);
    summary.companyChanged = true;
  }

  const depId = new Map(listDepartments(db).map((d) => [norm(d.name), d.id]));
  const created: { id: string; src: (typeof org.departments)[number] }[] = [];
  for (const d of org.departments) {
    if (depId.has(norm(d.name))) { if (mode === 'merge') summary.departmentsKept.push(d.name); continue; }
    const row = createDepartment(db, { name: d.name, description: d.description });
    updateDepartment(db, row.id, { instructions: d.instructions, budgetUsd: d.budgetUsd, color: d.color });
    depId.set(norm(d.name), row.id);
    created.push({ id: row.id, src: d });
    summary.departmentsToAdd.push(d.name);
  }

  const refOf = (e: (typeof org.employees)[number]) => e.ref ?? e.name;
  const refId = new Map<string, string>();
  if (new Set(org.employees.map(refOf)).size !== org.employees.length) throw invalid('employee refs must be unique');
  const pool = mode === 'merge' ? listEmployees(db) : [];
  for (const e of org.employees) {
    const hit = pool.findIndex((p) => norm(p.name) === norm(e.name));
    if (hit >= 0) { refId.set(refOf(e), pool.splice(hit, 1)[0]!.id); summary.employeesKept.push(e.name); continue; }
    const { ref: _r, department, ...rest } = e;
    if (department !== null && !depId.has(norm(department))) throw invalid(`employee "${e.name}" is in unknown department "${department}"`);
    const row = createEmployee(db, { ...rest, departmentId: department === null ? null : depId.get(norm(department))! });
    refId.set(refOf(e), row.id);
    summary.employeesToAdd.push(e.name);
    const esc = escalation(e);
    if (esc) summary.escalations.push(esc);
  }

  for (const { id, src } of created) {
    if (src.parent !== null) {
      const pid = depId.get(norm(src.parent));
      if (!pid) throw invalid(`department "${src.name}" has unknown parent "${src.parent}"`);
      svc.checkParent(id, pid);
      updateDepartment(db, id, { parentId: pid });
    }
    if (src.manager !== null) {
      const mid = refId.get(src.manager);
      if (!mid) throw invalid(`department "${src.name}" has unknown manager "${src.manager}"`);
      svc.checkDepartmentManager(mid);
      updateDepartment(db, id, { managerId: mid });
    }
  }

  for (const r of org.reporting) {
    const e = refId.get(r.employee);
    const m = refId.get(r.manager);
    if (!e || !m) throw invalid(`reporting line "${r.employee}" -> "${r.manager}" names an unknown employee`);
    svc.checkReportsTo(e, m);
    if (getEmployee(db, e)!.managerId !== m) { updateEmployee(db, e, { managerId: m }); summary.reportingUpdates++; }
  }
  return summary;
}
