import { describe, expect, it } from 'vitest';
import type { Department, Employee } from '@simployees/shared';
import { parseCommand, type CommandContext, type CommandPlan } from '../../src/commands/parse';

const emp = (id: string, name: string, title: string, over: Partial<Employee> = {}) =>
  ({ id, name, title, role: title, status: 'active', departmentId: null, ...over }) as Employee;
const dep = (id: string, name: string) => ({ id, name }) as Department;

const ctx: CommandContext = {
  employees: [
    emp('emp_1', 'Maya Cole', 'Security Engineer', { departmentId: 'dep_eng' }),
    emp('emp_2', 'Omar Reyes', 'Backend Engineer', { departmentId: 'dep_eng' }),
    emp('emp_3', 'Lina Park', 'Backend Engineer', { departmentId: 'dep_eng' }),
    emp('emp_4', 'Zed', 'QA Engineer', { departmentId: 'dep_qa', status: 'archived' }),
  ],
  departments: [dep('dep_eng', 'Engineering'), dep('dep_qa', 'Quality Assurance')],
  projects: [{ id: 'prj_1', name: 'Website', status: 'active' }],
  settings: { defaultProvider: 'mock', defaultModel: 'mock' },
};

const plan = (text: string) => {
  const r = parseCommand(text, ctx);
  if ('error' in r) throw new Error(`unexpected error: ${r.error}`);
  return r satisfies CommandPlan;
};
const error = (text: string) => {
  const r = parseCommand(text, ctx);
  if (!('error' in r)) throw new Error('expected an error');
  return r;
};

describe('parseCommand: spec examples', () => {
  it('Hire three Python developers.', () => {
    const p = plan('Hire three Python developers.');
    expect(p.actions).toHaveLength(3);
    expect(p.actions.every((a) => a.type === 'hire' && a.templateId === 'python_engineer')).toBe(true);
    const names = p.actions.map((a) => (a.type === 'hire' ? a.name : ''));
    expect(new Set(names).size).toBe(3);
    expect(names[0]).toBe('Python Developer 1');
    expect(p.actions[0]).toMatchObject({ provider: 'mock', model: 'mock' });
    expect(p.requiresConfirm).toBe(true);
    expect(p.summary).toMatch(/3/);
  });

  it('digits and number words both work, one and a are a single hire', () => {
    expect(plan('hire 4 qa testers').actions).toHaveLength(4);
    expect(plan('hire ten researchers').actions).toHaveLength(10);
    expect(plan('Hire a researcher').actions).toHaveLength(1);
    expect(plan('hire one QA tester').actions).toHaveLength(1);
  });

  it('one standard hire is confirmed but not expensive; a builder hire needs the permission confirmation', () => {
    // U9: every hire, a single standard one included, is shown as a plan and confirmed before it runs
    const qa = plan('hire a QA tester');
    expect(qa).toMatchObject({ requiresConfirm: true, reason: 'hire' });
    const py = plan('hire a python developer');
    expect(py).toMatchObject({ requiresConfirm: true, reason: 'permission' });
    expect(plan('hire two QA testers')).toMatchObject({ requiresConfirm: true, reason: 'expensive' });
  });

  it('generated names skip names already taken', () => {
    const r = parseCommand('hire two qa testers', { ...ctx, employees: [...ctx.employees, emp('emp_9', 'QA Tester 1', 'QA')] });
    expect((r as CommandPlan).actions.map((a) => (a.type === 'hire' ? a.name : ''))).toEqual(['QA Tester 2', 'QA Tester 3']);
  });

  it('Create a research department.', () => {
    expect(plan('Create a research department.').actions).toEqual([{ type: 'create_department', name: 'Research' }]);
    expect(error('create an engineering department').error).toMatch(/already exists/i);
  });

  it('Assign the website project to the engineering team. (membership only, no task assignment)', () => {
    const p = plan('Assign the website project to the engineering team.');
    expect(p.actions).toHaveLength(1);
    expect(p.actions[0]).toMatchObject({ type: 'assign_project_team', projectId: 'prj_1', departmentId: 'dep_eng', employeeIds: ['emp_1', 'emp_2', 'emp_3'] });
    expect(p.summary).toMatch(/does not assign any tasks/i);
    expect(p.requiresConfirm).toBe(false);
    expect(error('assign the shop project to the engineering team').error).toMatch(/project/i);
    expect(error('assign the website project to the legal team').error).toMatch(/team|department/i);
  });

  it('Have the security engineer review the backend.', () => {
    const p = plan('Have the security engineer review the backend.');
    expect(p.actions).toEqual([expect.objectContaining({ type: 'create_task', title: 'Review the backend', assigneeId: 'emp_1' })]);
  });

  it('an ambiguous role lists the candidates; an unknown one is an error', () => {
    const e = error('have the backend engineer review the api');
    expect(e.error).toContain('Omar Reyes');
    expect(e.error).toContain('Lina Park');
    expect(error('have the chef review the menu').error).toMatch(/no one|nobody|not find/i);
  });

  it('Organize an architecture meeting.', () => {
    const p = plan('Organize an architecture meeting.');
    expect(p.actions).toEqual([expect.objectContaining({ type: 'open_meeting', meetingType: 'architecture_review' })]);
    expect(p.requiresConfirm).toBe(false);
    expect(plan('organise a brainstorm meeting with Omar and Lina').actions[0]).toMatchObject({ participantIds: ['emp_2', 'emp_3'] });
    expect(error('organize a picnic meeting').error).toMatch(/type/i);
  });

  it('Stop all running agents. needs confirmation', () => {
    for (const t of ['Stop all running agents.', 'stop all']) {
      expect(plan(t)).toMatchObject({ actions: [{ type: 'stop_all' }], requiresConfirm: true, reason: 'destructive' });
    }
  });
});

describe('parseCommand: other verbs', () => {
  it('stop, pause, resume by name', () => {
    expect(plan('stop Omar')).toMatchObject({ actions: [{ type: 'stop', employeeId: 'emp_2' }], requiresConfirm: true, reason: 'destructive' });
    expect(plan('pause maya cole').actions[0]).toMatchObject({ type: 'pause', employeeId: 'emp_1' });
    expect(plan('resume Maya').actions[0]).toMatchObject({ type: 'resume', employeeId: 'emp_1' });
    expect(error('stop nobody').error).toMatch(/nobody/i);
    expect(error('stop backend engineer').error).toMatch(/Omar Reyes/);
  });

  it('message <name> <text> keeps the text as typed', () => {
    const p = plan('message Omar Please check the build, thanks');
    expect(p.actions[0]).toMatchObject({ type: 'message', employeeId: 'emp_2', text: 'Please check the build, thanks' });
    expect(p.requiresConfirm).toBe(false);
    expect(plan('message Omar Reyes: hello there').actions[0]).toMatchObject({ employeeId: 'emp_2', text: 'hello there' });
    expect(error('message Omar').error).toMatch(/text/i);
  });
});

describe('parseCommand: limits and unknown input', () => {
  it('hire 50 is an error, so is hire 0', () => {
    expect(error('hire 50 python developers').error).toMatch(/at most 10/i);
    expect(error('hire fifty python developers').error).toMatch(/at most 10/i);
    expect(error('hire 0 testers').error).toMatch(/at least one|at most 10/i);
  });

  it('anything else is not understood and offers three suggestions', () => {
    const e = error('make me a sandwich');
    expect(e.error).toMatch(/not understood/i);
    expect(e.suggestions).toHaveLength(3);
    expect(error('').error).toMatch(/type/i);
    expect(error('hire').suggestions).toHaveLength(3);
  });
});

describe('parseCommand: hire without a count', () => {
  it('a first word that is not a number is part of the role, and one person is hired', () => {
    for (const [text, name, tpl] of [
      ['hire python developers', 'Python Developer 1', 'python_engineer'],
      ['hire senior qa testers', 'Senior QA Tester 1', 'qa_engineer'],
      ['hire researchers', 'Researcher 1', 'researcher'],
    ] as const) {
      const p = plan(text);
      expect(p.actions).toHaveLength(1);
      expect(p.actions[0]).toMatchObject({ type: 'hire', name, templateId: tpl });
      expect(p.summary).not.toMatch(/undefined|NaN/);
    }
  });

  it('no parse ever returns a plan with no actions', () => {
    for (const t of ['hire', 'hire python developers', 'hire 0 testers', 'stop all', 'hire senior', 'hire the']) {
      const r = parseCommand(t, ctx);
      expect('error' in r || r.actions.length > 0).toBe(true);
    }
  });
});

describe('parseCommand: hire with a name (U9, F6)', () => {
  const hired = (text: string) => plan(text).actions.map((a) => (a.type === 'hire' ? { name: a.name, role: a.role, templateId: a.templateId } : null));
  it('"hire Mira as a designer" is the name Mira and the role Designer', () => {
    expect(hired('hire Mira as a designer')).toEqual([{ name: 'Mira', role: 'Designer', templateId: 'custom' }]);
  });
  it('"hire a designer named Zed" and "called Zed" give the name Zed', () => {
    expect(hired('hire a designer named Zed')).toEqual([{ name: 'Zed', role: 'Designer', templateId: 'custom' }]);
    expect(hired('Hire a QA tester called Zed Park.')).toEqual([{ name: 'Zed Park', role: 'QA Tester', templateId: 'qa_engineer' }]);
  });
  it('a two-word name and a longer role', () => {
    expect(hired('hire Mira Chen as a senior QA tester')).toEqual([{ name: 'Mira Chen', role: 'Senior QA Tester', templateId: 'qa_engineer' }]);
  });
  it('a named hire is one person, and the name must be free', () => {
    expect(error('hire two designers named Zed').error).toMatch(/one person/i);
    expect(error('hire Omar Reyes as a designer').error).toMatch(/already/i);
  });
  it('a name with no role asks for the role', () => {
    expect(error('hire named Zed').error).toMatch(/role/i);
  });
  it('unnamed phrasings are unchanged', () => {
    expect(hired('hire a designer')).toEqual([{ name: 'Designer 1', role: 'Designer', templateId: 'custom' }]);
  });
});
