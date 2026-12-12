import { describe, expect, it } from 'vitest';
import type { Department } from '@simployees/shared';
import type { EmployeeView } from '../../lib/types';
import { buildFlat, buildHierarchy, CEO_ID } from './tree';

const emp = (id: string, name: string, extra: Partial<EmployeeView> = {}) => ({
  id, name, title: '', role: 'r', departmentId: null, departmentName: null, managerId: null, status: 'active', ...extra,
}) as EmployeeView;
const dep = (id: string, name: string) => ({ id, name, archivedAt: null }) as Department;

describe('org chart tree', () => {
  it('roots at the CEO, nests by manager, hangs managerless and orphaned employees off the CEO', () => {
    const list = [emp('a', 'Ada'), emp('b', 'Bo', { managerId: 'a' }), emp('c', 'Cy', { managerId: 'b' }), emp('d', 'Di', { managerId: 'gone' })];
    const { nodes, edges } = buildHierarchy(list);
    expect(nodes.find((n) => n.id === CEO_ID)).toMatchObject({ kind: 'ceo', label: 'CEO (Human)', y: 0 });
    const edge = (t: string) => edges.find((e) => e.target === t)?.source;
    expect([edge('a'), edge('b'), edge('c'), edge('d')]).toEqual([CEO_ID, 'a', 'b', CEO_ID]);
    const y = (id: string) => nodes.find((n) => n.id === id)!.y;
    expect(y('a')).toBeLessThan(y('b'));
    expect(y('b')).toBeLessThan(y('c'));
    expect(y('d')).toBe(y('a'));
    expect(nodes).toHaveLength(5);
  });

  it('never loses people to a loop in the data and gives siblings separate columns', () => {
    const { nodes } = buildHierarchy([emp('a', 'A', { managerId: 'b' }), emp('b', 'B', { managerId: 'a' }), emp('c', 'C'), emp('d', 'D')]);
    expect(nodes.map((n) => n.id).sort()).toEqual(['a', 'b', 'c', 'ceo', 'd']);
    const xs = nodes.filter((n) => n.y === nodes.find((m) => m.id === 'c')!.y).map((n) => n.x);
    expect(new Set(xs).size).toBe(xs.length);
  });

  it('flat view makes one column per department plus Unassigned', () => {
    const { nodes, edges } = buildFlat(
      [emp('a', 'Ada', { departmentId: 'd1' }), emp('b', 'Bo', { departmentId: 'd1' }), emp('c', 'Cy', { departmentId: 'd2' }), emp('x', 'Xi')],
      [dep('d1', 'Eng'), dep('d2', 'Ops')],
    );
    expect(edges).toEqual([]);
    const heads = nodes.filter((n) => n.kind === 'department');
    expect(heads.map((h) => h.label)).toEqual(['Eng', 'Ops', 'Unassigned']);
    const x = (id: string) => nodes.find((n) => n.id === id)!.x;
    expect(x('a')).toBe(x('b'));
    expect(x('a')).toBeLessThan(x('c'));
    expect(x('c')).toBeLessThan(x('x'));
  });
});
