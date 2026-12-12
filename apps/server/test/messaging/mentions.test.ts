import { describe, expect, it } from 'vitest';
import type { Department, Employee } from '@simployees/shared';
import { parseMentions } from '../../src/messaging/mentions';

const emp = (id: string, name: string, title = '', departmentId: string | null = null, status = 'active') =>
  ({ id, name, title, departmentId, status }) as unknown as Employee;
const dep = (id: string, name: string, managerId: string | null = null) => ({ id, name, managerId }) as unknown as Department;

const employees = [
  emp('emp_alex', 'Alex Rivera', 'Staff Engineer', 'dep_eng'),
  emp('emp_ada', 'Ada Lovelace', 'Chief of Staff'),
  emp('emp_sam1', 'Sam Okoye', 'QA Lead'),
  emp('emp_sam2', 'Sam Lindqvist', 'Designer'),
  emp('emp_old', 'Olga Gone', 'Archivist', null, 'archived'),
];
const departments = [dep('dep_eng', 'Engineering', 'emp_alex'), dep('dep_qa', 'Quality Assurance')];
const parse = (t: string) => parseMentions(t, { employees, departments });

describe('parseMentions', () => {
  it('@Alex review the auth system resolves the first name', () => {
    expect(parse('@Alex review the auth system')).toMatchObject({ employeeIds: ['emp_alex'], departmentIds: [], unresolved: [] });
  });
  it('matches full name without spaces, case-insensitively', () => {
    expect(parse('hi @adalovelace and @ALEXRIVERA').employeeIds).toEqual(['emp_ada', 'emp_alex']);
  });
  it('matches a department with spaces removed', () => {
    expect(parse('@Engineering investigate the build').departmentIds).toEqual(['dep_eng']);
    expect(parse('@qualityassurance please test').departmentIds).toEqual(['dep_qa']);
  });
  it('matches a CamelCase title alias', () => {
    expect(parse('@ChiefOfStaff assemble a team').employeeIds).toEqual(['emp_ada']);
  });
  it('reports an unknown name as unresolved', () => {
    expect(parse('@Zed do it')).toMatchObject({ employeeIds: [], unresolved: ['Zed'] });
  });
  it('an ambiguous first name is unresolved with its candidates, never picked', () => {
    const r = parse('@Sam help');
    expect(r.employeeIds).toEqual([]);
    expect(r.unresolved).toEqual(['Sam']);
    expect(r.candidates.Sam).toEqual(['Sam Okoye', 'Sam Lindqvist']);
    expect(r.candidateIds.Sam).toEqual(['emp_sam1', 'emp_sam2']);
  });
  it('the full name disambiguates', () => {
    expect(parse('@SamOkoye help').employeeIds).toEqual(['emp_sam1']);
  });
  it('an email address is not a mention', () => {
    expect(parse('write to ada@example.com about it')).toMatchObject({ employeeIds: [], unresolved: [] });
  });
  it('trailing punctuation is dropped and duplicates collapse', () => {
    expect(parse('@Alex, then @alex. Also @Alex!').employeeIds).toEqual(['emp_alex']);
  });
  it('archived employees do not match', () => {
    expect(parse('@Olga').unresolved).toEqual(['Olga']);
  });
});

describe('non-Latin and accented names', () => {
  const intl = [emp('emp_sara', 'سارة'), emp('emp_jose', 'José Núñez'), emp('emp_li', '李 伟')];
  const p = (t: string) => parseMentions(t, { employees: intl, departments: [] });
  it('an Arabic name with no Latin letters can be mentioned', () => {
    expect(p('@سارة please review')).toMatchObject({ employeeIds: ['emp_sara'], unresolved: [] });
  });
  it('an accented name keeps its accents, by first or full name', () => {
    expect(p('@José and @JoséNúñez').employeeIds).toEqual(['emp_jose']);
  });
  it('a CJK first name resolves', () => {
    expect(p('@李 hi').employeeIds).toEqual(['emp_li']);
  });
});
