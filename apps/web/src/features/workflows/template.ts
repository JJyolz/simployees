import { MODE_COMPLETIONS, type WorkflowDefinitionInput, type WorkflowMode } from '@simployees/shared';

/** The role keys each mode starts with; employees are filled in order from the active ones. */
const ROLE_KEYS: Record<WorkflowMode, string[]> = {
  team: ['manager', 'member1'],
  pipeline: ['writer', 'reviewer'],
  swarm: ['member1', 'member2'],
  meeting: ['chair', 'member1'],
  debate: ['for', 'against'],
  gauntlet: ['implementer', 'reviewer1', 'reviewer2'],
  research: ['researcher1', 'researcher2', 'synthesizer'],
  engineering: ['planner', 'implementer', 'reviewer'],
  custom: ['doer'],
};

/** A starting definition for a mode; the CEO edits it before starting the run. */
export function template(mode: WorkflowMode, employeeIds: string[]): WorkflowDefinitionInput {
  const roles = ROLE_KEYS[mode].map((key, i) => ({ key, employeeId: employeeIds[i % Math.max(1, employeeIds.length)] ?? '' }));
  const base: WorkflowDefinitionInput = {
    mode, roles, objective: '', completion: MODE_COMPLETIONS[mode][0]!, acceptanceCriteria: [],
    limits: { maxMessages: 60, timeoutMs: 2 * 3_600_000, ...(mode === 'meeting' || mode === 'debate' ? { maxRounds: 2 } : {}) },
  };
  if (mode === 'pipeline') {
    base.steps = [
      { key: 'draft', roleKey: 'writer', instruction: 'Write the first draft.' },
      { key: 'check', roleKey: 'reviewer', instruction: 'Check the draft and fix what is wrong.', dependsOn: ['draft'] },
    ];
  }
  if (mode === 'swarm') base.steps = [{ key: 'task1', instruction: 'First piece of work.' }, { key: 'task2', instruction: 'Second piece of work.' }];
  if (mode === 'custom') base.steps = [{ key: 'step1', roleKey: 'doer', instruction: 'Describe the step.' }];
  return base;
}

export const takesSteps = (m: WorkflowMode) => m === 'pipeline' || m === 'swarm';
