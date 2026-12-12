import { describe, it, expect } from 'vitest';
import { openDb } from '../../src/db/db';
import { migrate } from '../../src/db/migrate';
import {
  createEmployee, getEmployee, listEmployees, updateEmployee,
  createDepartment, listDepartments, getCompany, updateCompany,
} from '../../src/org/repo';

function fresh() { const db = openDb(':memory:'); migrate(db); return db; }

describe('org repo', () => {
  it('creates an employee with safe defaults and round-trips', () => {
    const db = fresh();
    const e = createEmployee(db, { name: 'Ada', role: 'Engineer', provider: 'mock', avatar: { hat: 1 } });
    expect(e.id).toMatch(/^emp_/);
    expect(e.permissionProfile).toBe('standard');
    expect(e.autonomy).toBe('assisted');
    expect(e.status).toBe('active');
    expect(e.simulated).toBe(false);
    expect(getEmployee(db, e.id)).toEqual(e);
    expect(e.avatar).toEqual({ hat: 1 });
  });
  it('lists, excluding archived by default, and updates', () => {
    const db = fresh();
    const a = createEmployee(db, { name: 'A', role: 'r', provider: 'mock' });
    const b = createEmployee(db, { name: 'B', role: 'r', provider: 'mock' });
    const up = updateEmployee(db, b.id, { status: 'archived', title: 'Gone' });
    expect(up.title).toBe('Gone');
    expect(listEmployees(db).map((x) => x.id)).toEqual([a.id]);
    expect(listEmployees(db, { includeArchived: true })).toHaveLength(2);
  });
  it('rejects invalid employee input', () => {
    expect(() => createEmployee(fresh(), { name: '', role: 'r', provider: 'mock' })).toThrow();
  });
  it('rejects duplicate non-archived department names', () => {
    const db = fresh();
    createDepartment(db, { name: 'Eng' });
    expect(() => createDepartment(db, { name: 'Eng' })).toThrow();
    expect(listDepartments(db)).toHaveLength(1);
  });
  it('reads and updates the company', () => {
    const db = fresh();
    expect(getCompany(db).name).toBeTruthy();
    expect(updateCompany(db, { name: 'Acme', instructions: 'Be kind' })).toMatchObject({ name: 'Acme', instructions: 'Be kind' });
  });

  it('updateEmployee ignores undefined patch values', () => {
    const db = fresh();
    const e = createEmployee(db, { name: 'Ada', role: 'Engineer', provider: 'mock', autonomy: 'manual' });
    const u = updateEmployee(db, e.id, { autonomy: undefined, title: 'Lead' });
    expect(u.autonomy).toBe('manual');
    expect(u.title).toBe('Lead');
  });

  it('createDepartment stores the trimmed name', () => {
    const db = fresh();
    expect(createDepartment(db, { name: '  Ops  ' }).name).toBe('Ops');
  });
});
