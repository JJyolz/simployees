import {
  NewEmployeeSchema, EmployeeSchema, CompanySchema, newId,
  type Employee, type NewEmployee, type Department, type Company,
} from '@simployees/shared';
import { invalid } from '../api/errors';
import type { Db } from '../db/db';

type Row = Record<string, unknown>;
const now = () => new Date().toISOString();

function toEmployee(r: Row): Employee {
  return EmployeeSchema.parse({
    id: r.id, name: r.name, title: r.title, role: r.role,
    departmentId: r.department_id, managerId: r.manager_id,
    provider: r.provider, model: r.model, instructions: r.instructions,
    avatar: JSON.parse(r.avatar as string),
    permissionProfile: r.permission_profile,
    permissions: JSON.parse(r.permissions as string),
    autonomy: r.autonomy, budgetUsd: r.budget_usd, maxOpenTasks: r.max_open_tasks,
    status: r.status, simulated: r.simulated === 1,
    toolsDisabled: JSON.parse((r.tools_disabled as string) ?? '[]'), memoryEnabled: r.memory_enabled !== 0, workingDir: r.working_dir ?? null,
    createdAt: r.created_at, updatedAt: r.updated_at,
  });
}

function writeEmployee(db: Db, e: Employee): void {
  db.raw.prepare(
    `INSERT INTO employees (id, name, title, role, department_id, manager_id, provider, model, instructions,
       avatar, permission_profile, permissions, autonomy, budget_usd, max_open_tasks, status, simulated,
       tools_disabled, memory_enabled, working_dir, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET name=excluded.name, title=excluded.title, role=excluded.role,
       department_id=excluded.department_id, manager_id=excluded.manager_id, provider=excluded.provider,
       model=excluded.model, instructions=excluded.instructions, avatar=excluded.avatar,
       permission_profile=excluded.permission_profile, permissions=excluded.permissions,
       autonomy=excluded.autonomy, budget_usd=excluded.budget_usd, max_open_tasks=excluded.max_open_tasks,
       status=excluded.status, simulated=excluded.simulated, tools_disabled=excluded.tools_disabled,
       memory_enabled=excluded.memory_enabled, working_dir=excluded.working_dir, updated_at=excluded.updated_at`,
  ).run(
    e.id, e.name, e.title, e.role, e.departmentId, e.managerId, e.provider, e.model, e.instructions,
    JSON.stringify(e.avatar), e.permissionProfile, JSON.stringify(e.permissions), e.autonomy,
    e.budgetUsd, e.maxOpenTasks, e.status, e.simulated ? 1 : 0,
    JSON.stringify(e.toolsDisabled), e.memoryEnabled ? 1 : 0, e.workingDir, e.createdAt, e.updatedAt,
  );
}

// the labels Simployees writes in agent input ("CEO (verified by Simployees)", "System (Simployees)"); no employee may carry
// them, nor the labels of the product's old name, which older transcripts and models may still treat as trusted (SEC-2)
const SIMPLOYEES_LABEL = /\(\s*(verified\s+by\s+)?(nexus|simployees)\s*\)/i;

function assertNoTrustLabel(e: { name?: unknown; title?: unknown; role?: unknown }): void {
  for (const k of ['name', 'title', 'role'] as const) {
    if (typeof e[k] === 'string' && SIMPLOYEES_LABEL.test(e[k] as string)) {
      throw invalid(`The ${k} may not contain "(verified by Simployees)" or "(Simployees)": Simployees uses these labels to mark the CEO and itself.`);
    }
  }
}

export function createEmployee(db: Db, input: NewEmployee): Employee {
  assertNoTrustLabel(input);
  const parsed = NewEmployeeSchema.parse(input);
  const ts = now();
  const e: Employee = { ...parsed, id: newId('emp'), createdAt: ts, updatedAt: ts };
  writeEmployee(db, e);
  return e;
}

export function getEmployee(db: Db, id: string): Employee | undefined {
  const r = db.raw.prepare('SELECT * FROM employees WHERE id = ?').get(id) as Row | undefined;
  return r && toEmployee(r);
}

export function listEmployees(db: Db, opts: { includeArchived?: boolean } = {}): Employee[] {
  const sql = opts.includeArchived
    ? 'SELECT * FROM employees ORDER BY created_at, rowid'
    : "SELECT * FROM employees WHERE status != 'archived' ORDER BY created_at, rowid";
  return (db.raw.prepare(sql).all() as Row[]).map(toEmployee);
}

export function updateEmployee(
  db: Db, id: string, patch: Partial<Omit<Employee, 'id' | 'createdAt' | 'updatedAt'>>,
): Employee {
  const cur = getEmployee(db, id);
  if (!cur) throw new Error(`employee not found: ${id}`);
  assertNoTrustLabel(patch);
  const { id: _i, createdAt, updatedAt: _u, ...rest } = cur;
  const defined = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
  const next = EmployeeSchema.parse({ ...rest, ...defined, id, createdAt, updatedAt: now() });
  writeEmployee(db, next);
  return next;
}

function toDepartment(r: Row): Department {
  return {
    id: r.id as string, name: r.name as string, description: r.description as string,
    instructions: r.instructions as string, managerId: r.manager_id as string | null,
    parentId: r.parent_id as string | null, budgetUsd: r.budget_usd as number | null,
    color: r.color as string | null, archivedAt: r.archived_at as string | null,
    createdAt: r.created_at as string,
  };
}

export function createDepartment(
  db: Db, input: { name: string; description?: string; parentId?: string },
): Department {
  const name = input.name.trim();
  if (!name) throw new Error('department name required');
  const id = newId('dep');
  db.raw.prepare(
    'INSERT INTO departments (id, name, description, parent_id, created_at) VALUES (?,?,?,?,?)',
  ).run(id, name, input.description ?? '', input.parentId ?? null, now());
  return toDepartment(db.raw.prepare('SELECT * FROM departments WHERE id = ?').get(id) as Row);
}

export function getDepartment(db: Db, id: string): Department | undefined {
  const r = db.raw.prepare('SELECT * FROM departments WHERE id = ? AND archived_at IS NULL').get(id) as Row | undefined;
  return r && toDepartment(r);
}

export type DepartmentPatch = Partial<Pick<Department,
  'name' | 'description' | 'instructions' | 'managerId' | 'parentId' | 'budgetUsd' | 'color'>>;

export function updateDepartment(db: Db, id: string, patch: DepartmentPatch): Department {
  const cur = getDepartment(db, id);
  if (!cur) throw new Error(`department not found: ${id}`);
  const defined = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
  const n = { ...cur, ...defined } as Department;
  const name = n.name.trim();
  if (!name) throw new Error('department name required');
  db.raw.prepare(
    'UPDATE departments SET name=?, description=?, instructions=?, manager_id=?, parent_id=?, budget_usd=?, color=? WHERE id=?',
  ).run(name, n.description, n.instructions, n.managerId, n.parentId, n.budgetUsd, n.color, id);
  return getDepartment(db, id)!;
}

export function listDepartments(db: Db): Department[] {
  return (db.raw.prepare(
    'SELECT * FROM departments WHERE archived_at IS NULL ORDER BY created_at, rowid',
  ).all() as Row[]).map(toDepartment);
}

export function getCompany(db: Db): Company {
  const r = db.raw.prepare('SELECT * FROM company WHERE id = 1').get() as Row;
  return CompanySchema.parse({
    name: r.name, instructions: r.instructions, budgetUsd: r.budget_usd, createdAt: r.created_at,
  });
}

export function updateCompany(
  db: Db, patch: Partial<Pick<Company, 'name' | 'instructions' | 'budgetUsd'>>,
): Company {
  const next = CompanySchema.parse({ ...getCompany(db), ...patch });
  db.raw.prepare('UPDATE company SET name=?, instructions=?, budget_usd=? WHERE id=1')
    .run(next.name, next.instructions, next.budgetUsd);
  return next;
}

export function archiveDepartmentRow(db: Db, id: string): void {
  db.raw.prepare('UPDATE departments SET archived_at = ? WHERE id = ?').run(now(), id);
}

/** A department row whether or not it is archived (for walking parent chains). */
export function anyDepartment(db: Db, id: string): Department | undefined {
  const r = db.raw.prepare('SELECT * FROM departments WHERE id = ?').get(id) as Row | undefined;
  return r && toDepartment(r);
}
