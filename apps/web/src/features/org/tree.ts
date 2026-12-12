import type { Department } from '@simployees/shared';
import type { EmployeeView } from '../../lib/types';

export const CEO_ID = 'ceo';
export const NODE_W = 188;
export const NODE_H = 64;
const GAP_X = 28;
const GAP_Y = 56;
const COL_GAP = 40;
const HEAD_H = 40;

export interface OrgNode {
  id: string;
  kind: 'ceo' | 'employee' | 'department';
  label: string;
  sub: string;
  x: number;
  y: number;
  /** Hierarchical layout only: an employee whose manager is not on the payroll hangs off the CEO. */
  parentId: string | null;
}
export interface OrgEdge { id: string; source: string; target: string }
export interface OrgLayout { nodes: OrgNode[]; edges: OrgEdge[] }

const byName = (a: EmployeeView, b: EmployeeView) => a.name.localeCompare(b.name);
const sub = (e: EmployeeView) => e.title || e.role;

/**
 * The reporting tree: a root "CEO (Human)", employees under their manager, employees with no manager
 * (or a manager who is not listed, e.g. archived) under the CEO. Pure: positions are tidy-tree columns.
 */
export function buildHierarchy(employees: EmployeeView[]): OrgLayout {
  const live = new Map(employees.map((e) => [e.id, e]));
  const children = new Map<string, EmployeeView[]>();
  const parentOf = (e: EmployeeView) => (e.managerId && e.managerId !== e.id && live.has(e.managerId) ? e.managerId : CEO_ID);
  for (const e of [...employees].sort(byName)) {
    const p = parentOf(e);
    children.set(p, [...(children.get(p) ?? []), e]);
  }
  // A reporting loop in the data would hide its members: attach whatever the walk from the CEO misses to the CEO.
  const seen = new Set<string>();
  const walk = (id: string) => { seen.add(id); for (const c of children.get(id) ?? []) if (!seen.has(c.id)) walk(c.id); };
  walk(CEO_ID);
  for (const e of [...employees].sort(byName)) {
    if (seen.has(e.id)) continue;
    children.set(CEO_ID, [...(children.get(CEO_ID) ?? []), e]);
    walk(e.id);
  }

  const nodes: OrgNode[] = [];
  const edges: OrgEdge[] = [];
  let nextLeaf = 0;
  const place = (id: string, depth: number, parentId: string | null, ancestors: Set<string>): number => {
    const kids = (children.get(id) ?? []).filter((c) => !ancestors.has(c.id));
    const next = new Set(ancestors).add(id);
    const xs = kids.map((k) => place(k.id, depth + 1, id, next));
    const x = xs.length ? (xs[0]! + xs[xs.length - 1]!) / 2 : nextLeaf++ * (NODE_W + GAP_X);
    const e = live.get(id);
    nodes.push({
      id, kind: id === CEO_ID ? 'ceo' : 'employee', label: e?.name ?? 'CEO (Human)', sub: e ? sub(e) : 'You',
      x, y: depth * (NODE_H + GAP_Y), parentId,
    });
    if (parentId) edges.push({ id: `${parentId}->${id}`, source: parentId, target: id });
    return x;
  };
  place(CEO_ID, 0, null, new Set());
  return { nodes, edges };
}

/** Flat view: one column per department (oldest first, then "Unassigned"), no reporting lines. */
export function buildFlat(employees: EmployeeView[], departments: Department[]): OrgLayout {
  const deps = departments.filter((d) => !d.archivedAt);
  const known = new Set(deps.map((d) => d.id));
  const cols: { id: string; name: string; people: EmployeeView[] }[] = deps.map((d) => ({
    id: d.id, name: d.name, people: employees.filter((e) => e.departmentId === d.id).sort(byName),
  }));
  const loose = employees.filter((e) => !e.departmentId || !known.has(e.departmentId)).sort(byName);
  if (loose.length) cols.push({ id: 'unassigned', name: 'Unassigned', people: loose });
  const nodes: OrgNode[] = [];
  cols.forEach((c, i) => {
    const x = i * (NODE_W + COL_GAP);
    nodes.push({ id: `dep:${c.id}`, kind: 'department', label: c.name, sub: `${c.people.length}`, x, y: 0, parentId: null });
    c.people.forEach((e, j) => nodes.push({ id: e.id, kind: 'employee', label: e.name, sub: sub(e), x, y: HEAD_H + 16 + j * (NODE_H + 16), parentId: null }));
  });
  return { nodes, edges: [] };
}
