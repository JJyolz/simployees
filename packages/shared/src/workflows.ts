import { z } from 'zod';
import { MEETING_TYPES, WORKFLOW_MODES, type WorkflowMode } from './enums';

export const WORKFLOW_COMPLETIONS = ['all_tasks_done', 'manager_reports', 'ceo_approves', 'rounds_done'] as const;
export type WorkflowCompletion = (typeof WORKFLOW_COMPLETIONS)[number];
export const WORKFLOW_RUN_STATUSES = ['running', 'paused', 'completed', 'failed', 'cancelled'] as const;
export type WorkflowRunStatus = (typeof WORKFLOW_RUN_STATUSES)[number];

/** Limits of one run: the message budget counts every activation and message the run causes. */
export const WORKFLOW_MAX_MESSAGES = 500;
export const WORKFLOW_MAX_TIMEOUT_MS = 7 * 24 * 3_600_000;

export const MODE_INFO: Record<WorkflowMode, { label: string; description: string; roles: string }> = {
  team: { label: 'Team', description: 'A manager gets the objective and the roster, breaks the work down and delegates it with tasks.', roles: 'manager + members' },
  pipeline: { label: 'Pipeline', description: 'Steps become tasks with dependencies; each starts when the steps it depends on are completed.', roles: 'one role per step' },
  swarm: { label: 'Swarm', description: 'A pool of unassigned tasks; members claim them one at a time until the pool is empty.', roles: 'members' },
  meeting: { label: 'Meeting', description: 'A bounded meeting on the objective; the run ends with the summary.', roles: '2 to 6 participants (chair optional)' },
  debate: { label: 'Debate', description: 'A technical debate of at least two rounds; the summary must record the disagreements.', roles: '2 to 6 participants' },
  gauntlet: { label: 'Gauntlet', description: 'One implementer; every reviewer in turn tries to invalidate the work. It passes only if all approve the same version.', roles: 'implementer + reviewers' },
  research: { label: 'Research', description: 'Researchers investigate in parallel and publish findings with sources; a synthesizer then works only from those findings.', roles: 'researchers + synthesizer' },
  engineering: { label: 'Engineering', description: 'Plan, implement in the project worktree, the implementer tests that same worktree with run_tests, then a different person reviews.', roles: 'planner, implementer, reviewer' },
  custom: { label: 'Custom', description: 'Your own definition: with steps it runs as a pipeline, without steps as a team with a manager.', roles: 'as defined' },
};

/** Completion rules each mode accepts; the first is the default. */
export const MODE_COMPLETIONS: Record<WorkflowMode, readonly WorkflowCompletion[]> = {
  team: ['manager_reports', 'ceo_approves', 'all_tasks_done'],
  pipeline: ['all_tasks_done'],
  swarm: ['all_tasks_done'],
  meeting: ['rounds_done'],
  debate: ['rounds_done'],
  gauntlet: ['all_tasks_done'],
  research: ['all_tasks_done'],
  engineering: ['all_tasks_done'],
  // with steps a custom workflow is a pipeline (all_tasks_done only); without steps it is a team
  custom: ['all_tasks_done', 'manager_reports', 'ceo_approves'],
};

const Key = z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/, 'use lowercase letters, digits, - or _ (start with a letter)');
const Criteria = z.array(z.string().trim().min(1).max(500)).max(20);

export const WorkflowRoleSchema = z.object({ key: Key, employeeId: z.string().min(1).max(100) }).strict();
export const WorkflowStepSchema = z.object({
  key: Key.optional(),
  title: z.string().trim().min(1).max(200).optional(),
  roleKey: Key.optional(),
  instruction: z.string().trim().min(1).max(4000),
  dependsOn: z.array(Key).max(20).optional(),
  acceptanceCriteria: Criteria.optional(),
  /** Evidence the assignee must attach before reporting the step complete (e.g. test_result from run_tests). */
  requiredEvidence: z.array(z.enum(['file_change', 'test_result', 'artifact'])).max(3).optional(),
}).strict();
export const WorkflowLimitsSchema = z.object({
  maxMessages: z.number().int().min(1).max(WORKFLOW_MAX_MESSAGES),
  maxRounds: z.number().int().min(1).max(5).optional(),
  timeoutMs: z.number().int().min(60_000).max(WORKFLOW_MAX_TIMEOUT_MS),
}).strict();

const Base = z.object({
  mode: z.enum(WORKFLOW_MODES),
  roles: z.array(WorkflowRoleSchema).min(1).max(12),
  objective: z.string().trim().min(1).max(4000),
  steps: z.array(WorkflowStepSchema).max(20).optional(),
  limits: WorkflowLimitsSchema,
  completion: z.enum(WORKFLOW_COMPLETIONS),
  /** Copied onto every task the run creates. */
  acceptanceCriteria: Criteria.default([]),
  /** Meeting mode only; debate is always technical_debate. */
  meetingType: z.enum(MEETING_TYPES).optional(),
  projectId: z.string().min(1).max(100).optional(),
}).strict();

export type WorkflowStep = z.output<typeof WorkflowStepSchema>;
export type WorkflowRole = z.output<typeof WorkflowRoleSchema>;

export const stepKey = (s: WorkflowStep, i: number) => s.key ?? `step${i + 1}`;
const GAUNTLET_KEYS = { implementer: 'implementer' } as const;
const ENGINEERING_KEYS = ['planner', 'implementer', 'reviewer'] as const;

type Ctx = z.RefinementCtx;
const issue = (c: Ctx, path: (string | number)[], message: string) => c.addIssue({ code: 'custom', path, message });

function checkSteps(def: z.output<typeof Base>, c: Ctx, opts: { roleRequired: boolean; depsAllowed: boolean }): void {
  const steps = def.steps ?? [];
  const roleKeys = new Set(def.roles.map((r) => r.key));
  const keys = steps.map(stepKey);
  keys.forEach((k, i) => { if (keys.indexOf(k) !== i) issue(c, ['steps', i, 'key'], `step key "${k}" is used twice`); });
  steps.forEach((s, i) => {
    if (s.roleKey && !roleKeys.has(s.roleKey)) issue(c, ['steps', i, 'roleKey'], `no role has the key "${s.roleKey}"`);
    if (!s.roleKey && opts.roleRequired) issue(c, ['steps', i, 'roleKey'], 'every step needs a role');
    if (s.dependsOn?.length && !opts.depsAllowed) issue(c, ['steps', i, 'dependsOn'], `${def.mode} steps cannot depend on each other`);
    for (const d of s.dependsOn ?? []) {
      if (d === keys[i]) issue(c, ['steps', i, 'dependsOn'], 'a step cannot depend on itself');
      else if (!keys.includes(d)) issue(c, ['steps', i, 'dependsOn'], `no step has the key "${d}"`);
    }
  });
  // cycles: repeatedly remove steps whose dependencies are all removed
  const left = new Map(steps.map((s, i) => [keys[i]!, new Set(s.dependsOn ?? [])]));
  let changed = true;
  while (changed) {
    changed = false;
    for (const [k, deps] of left) if ([...deps].every((d) => !left.has(d))) { left.delete(k); changed = true; }
  }
  if (left.size) issue(c, ['steps'], `the dependencies form a cycle: ${[...left.keys()].join(', ')}`);
}

function needRoles(def: z.output<typeof Base>, c: Ctx, keys: readonly string[]): void {
  const have = new Set(def.roles.map((r) => r.key));
  for (const k of keys) if (!have.has(k)) issue(c, ['roles'], `${def.mode} needs a role with the key "${k}"`);
}

function noSteps(def: z.output<typeof Base>, c: Ctx): void {
  if (def.steps?.length) issue(c, ['steps'], `${def.mode} does not take steps`);
}

/**
 * The definition of a workflow. Structure only: whether the employees exist and are active is checked by the server
 * when a run starts.
 */
export const WorkflowDefinitionSchema = Base.superRefine((def, c) => {
  const roleKeys = def.roles.map((r) => r.key);
  roleKeys.forEach((k, i) => { if (roleKeys.indexOf(k) !== i) issue(c, ['roles', i, 'key'], `role key "${k}" is used twice`); });
  if (!MODE_COMPLETIONS[def.mode].includes(def.completion)) {
    issue(c, ['completion'], `${def.mode} completes with ${MODE_COMPLETIONS[def.mode].join(' or ')}`);
  }
  if (def.meetingType && def.mode !== 'meeting') issue(c, ['meetingType'], 'only meeting mode takes a meeting type');
  const emp = (k: string) => def.roles.find((r) => r.key === k)?.employeeId;
  switch (def.mode) {
    case 'team':
      needRoles(def, c, ['manager']);
      noSteps(def, c);
      break;
    case 'pipeline':
      if (!def.steps?.length) issue(c, ['steps'], 'a pipeline needs at least one step');
      checkSteps(def, c, { roleRequired: true, depsAllowed: true });
      break;
    case 'swarm':
      if (!def.steps?.length) issue(c, ['steps'], 'a swarm needs at least one task in its pool');
      checkSteps(def, c, { roleRequired: false, depsAllowed: false });
      break;
    case 'meeting':
    case 'debate':
      if (def.roles.length < 2 || def.roles.length > 6) issue(c, ['roles'], `a ${def.mode} needs 2 to 6 participants`);
      if (new Set(def.roles.map((r) => r.employeeId)).size !== def.roles.length) issue(c, ['roles'], 'each participant can take part once');
      if (def.mode === 'debate' && (def.limits.maxRounds ?? 2) < 2) issue(c, ['limits', 'maxRounds'], 'a debate needs at least 2 rounds');
      noSteps(def, c);
      break;
    case 'gauntlet': {
      needRoles(def, c, [GAUNTLET_KEYS.implementer]);
      const reviewers = def.roles.filter((r) => r.key !== GAUNTLET_KEYS.implementer);
      if (!reviewers.length) issue(c, ['roles'], 'a gauntlet needs at least one reviewer role');
      if (reviewers.some((r) => r.employeeId === emp(GAUNTLET_KEYS.implementer))) issue(c, ['roles'], 'a reviewer cannot be the implementer');
      if (new Set(reviewers.map((r) => r.employeeId)).size !== reviewers.length) issue(c, ['roles'], 'each reviewer must be a different employee');
      noSteps(def, c);
      break;
    }
    case 'research':
      needRoles(def, c, ['synthesizer']);
      if (def.roles.length < 2) issue(c, ['roles'], 'research needs at least one researcher besides the synthesizer');
      noSteps(def, c);
      break;
    case 'engineering':
      needRoles(def, c, ENGINEERING_KEYS);
      if (!def.projectId) issue(c, ['projectId'], 'engineering needs a code project: the work happens in its worktrees and run_tests records the test result');
      if (emp('reviewer') && emp('reviewer') === emp('implementer')) issue(c, ['roles'], 'the reviewer cannot be the implementer');
      noSteps(def, c);
      break;
    case 'custom':
      if (def.steps?.length) {
        checkSteps(def, c, { roleRequired: true, depsAllowed: true });
        if (def.completion !== 'all_tasks_done') issue(c, ['completion'], 'a custom workflow with steps completes with all_tasks_done');
      } else {
        needRoles(def, c, ['manager']);
      }
      break;
  }
});
export type WorkflowDefinition = z.output<typeof WorkflowDefinitionSchema>;
export type WorkflowDefinitionInput = z.input<typeof WorkflowDefinitionSchema>;

/** The steps the pipeline engine runs: the definition's own, or the engineering preset. */
export function pipelineSteps(def: WorkflowDefinition): (WorkflowStep & { key: string; roleKey: string })[] {
  if (def.mode === 'engineering') {
    return [
      { key: 'plan', title: 'Plan', roleKey: 'planner', instruction: `Write a short implementation plan for the objective: the files to change, the risks and how it will be tested. Objective: ${def.objective}` },
      { key: 'implement', title: 'Implement', roleKey: 'implementer', dependsOn: ['plan'], instruction: 'Implement the plan in your project worktree and commit it with commit_work. Report the files you changed as evidence.' },
      // the implementer tests: each employee has their own worktree, and only theirs holds the implementation
      { key: 'test', title: 'Test', roleKey: 'implementer', dependsOn: ['implement'], requiredEvidence: ['test_result'], instruction: 'Run the project tests with run_tests in your worktree, the one you implemented in (it records the run as test_result evidence). Fix what fails, then report what passed.' },
      { key: 'review', title: 'Independent review', roleKey: 'reviewer', dependsOn: ['test'], instruction: 'Review the implementation independently: you did not write it. Check it against the objective and the acceptance criteria and report what is wrong or missing.' },
    ];
  }
  return (def.steps ?? []).map((s, i) => ({ ...s, key: stepKey(s, i), roleKey: s.roleKey ?? '' }));
}

/** Gauntlet reviewers are asked to break the work from these angles, one per reviewer, in order. */
export const GAUNTLET_FOCUS = [
  'functional test: run it and try inputs and paths that should break it',
  'screenshot inspection where your tools allow it, otherwise a close reading of the visible output',
  'security review: secrets, injection, unsafe file or network access, missing permission checks',
  'regression: what used to work and may now be broken',
] as const;
