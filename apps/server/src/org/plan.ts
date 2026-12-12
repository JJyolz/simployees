import { WorkflowDefinitionSchema, type Employee, type WorkflowDefinition } from '@simployees/shared';
import { ApiError, notFound } from '../api/errors';
import type { AppContext } from '../context';
import { getEmployee } from './repo';
import { getTemplate } from './templates';
import { getProject } from '../tasks/repo';

/**
 * Team contract: POST /api/objectives/plan. A DRAFT pipeline for one objective in one connected code project, on the
 * verified engineering path: the manager specifies (file_change), someone the manager may delegate to implements
 * (file_change + test_result), and a different person reviews independently with their own tests (test_result).
 * Deterministic: no model is called and nothing is written. The CEO edits or submits it with POST /api/workflows.
 */
export interface StaffingSuggestion { templateId: string; role: string; reason: string }
export interface ObjectivePlan { name: string; definition: WorkflowDefinition; warnings: string[]; staffing: StaffingSuggestion[] }

const IMPLEMENTS = /engineer|developer|programmer|coder|implement/i;
const REVIEWS = /\bqa\b|quality|test|review|security/i;
const forbidden = (m: string) => new ApiError(403, 'forbidden', m);
const conflict = (m: string) => new ApiError(409, 'conflict', m);
const words = (e: Employee) => `${e.title ?? ''} ${e.role}`;

export function planObjective(ctx: AppContext, input: { objective: string; projectId: string; managerId: string }): ObjectivePlan {
  const p = getProject(ctx.db, input.projectId);
  if (!p) throw notFound('project');
  const manager = getEmployee(ctx.db, input.managerId);
  if (!manager) throw notFound('employee');
  if (p.status !== 'active' || p.kind !== 'code' || !p.repoPath) {
    throw conflict(`Project "${p.name}" is not an active, connected code project: connect a repository first.`);
  }
  if (!p.members.some((m) => m.employeeId === manager.id)) throw forbidden(`${manager.name} is not a member of project "${p.name}".`);
  if (manager.status !== 'active') throw conflict(`${manager.name} is ${manager.status}. Only an active employee can lead the objective.`);

  const warnings: string[] = [];
  // the same authority rule the task service enforces: direct reports, or colleagues in the manager's own department
  const mayDelegate = (e: Employee) => e.managerId === manager.id || (!!manager.departmentId && e.departmentId === manager.departmentId);
  const eligible: Employee[] = [];
  for (const m of p.members) {
    if (m.employeeId === manager.id) continue;
    const e = getEmployee(ctx.db, m.employeeId);
    if (!e) continue;
    if (e.status !== 'active') { warnings.push(`${e.name} is ${e.status}, so is not planned in.`); continue; }
    if (!mayDelegate(e)) { warnings.push(`${e.name} is not ${manager.name}'s report and not in ${manager.name}'s department, so ${manager.name} may not delegate to them.`); continue; }
    eligible.push(e);
  }
  const impl = eligible.find((e) => IMPLEMENTS.test(words(e)) && !REVIEWS.test(words(e))) ?? eligible.find((e) => IMPLEMENTS.test(words(e))) ?? eligible[0] ?? manager;
  const reviewer = eligible.find((e) => e.id !== impl.id && REVIEWS.test(words(e))) ?? eligible.find((e) => e.id !== impl.id)
    ?? (manager.id !== impl.id ? manager : undefined);
  if (!reviewer) {
    throw conflict(`No independent review is possible: nobody in project "${p.name}" other than ${impl.name} is available to ${manager.name}. Add a reviewer to the project first.`);
  }
  const staffing: StaffingSuggestion[] = [];
  const suggest = (templateId: string, reason: string) => staffing.push({ templateId, role: getTemplate(templateId)?.title ?? templateId, reason });
  if (impl.id === manager.id) {
    warnings.push(`Nobody ${manager.name} may delegate to can implement: ${manager.name} implements.`);
    suggest('backend_engineer', 'No engineer the manager may delegate to is in this project.');
  }
  if (reviewer.id === manager.id) {
    warnings.push(`No separate reviewer is available: ${manager.name} reviews, which is independent of ${impl.name} but not of the specification.`);
    suggest('qa_engineer', 'For an independent review by someone who wrote neither the specification nor the code.');
  }

  const objective = input.objective.trim();
  const short = objective.length > 60 ? `${objective.slice(0, 59)}…` : objective;
  const definition = WorkflowDefinitionSchema.parse({
    mode: 'pipeline', objective, projectId: p.id, completion: 'all_tasks_done',
    limits: { maxMessages: 200, timeoutMs: 4 * 3_600_000 },
    roles: [{ key: 'spec', employeeId: manager.id }, { key: 'impl', employeeId: impl.id }, { key: 'review', employeeId: reviewer.id }],
    steps: [
      { key: 'spec', roleKey: 'spec', title: 'Specify', requiredEvidence: ['file_change'],
        instruction: `Write SPEC.md for the objective: the behaviour, inputs and outputs, and examples with expected results. Commit it with commit_work, then report_completion. Objective: ${objective}` },
      { key: 'impl', roleKey: 'impl', title: 'Implement', dependsOn: ['spec'], requiredEvidence: ['file_change', 'test_result'],
        instruction: 'Implement SPEC.md in your project worktree with tests for its examples, using the test runner the project already has. Commit with commit_work, then run run_tests on that commit. Fix and repeat until they pass, then report_completion.' },
      { key: 'review', roleKey: 'review', title: 'Independent review', dependsOn: ['impl'], requiredEvidence: ['test_result'],
        instruction: 'Review independently: you did not write the code. Write your own tests from SPEC.md (not from the implementation), commit them, run run_tests, and report what passes or fails. Do not change the implementation.' },
    ],
  });
  return { name: `Objective: ${short}`, definition, warnings, staffing };
}
