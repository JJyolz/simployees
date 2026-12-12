import { pipelineSteps } from '@simployees/shared';
import { header, newTask, roleEmployee, tasksOutcome, title, type ModeHandler } from './types';

/**
 * Pipeline (also engineering and custom with steps): one task per step, assigned to its role, with the step
 * dependencies as task dependencies. The task service holds a step blocked until its dependencies complete.
 */
export const pipeline: ModeHandler = {
  start(r) {
    const steps = pipelineSteps(r.def);
    const ids: Record<string, string> = {};
    // dependencies first: the definition has no cycles, so this always empties the list
    const left = [...steps];
    while (left.length) {
      const i = left.findIndex((s) => (s.dependsOn ?? []).every((d) => ids[d]));
      const s = left.splice(i, 1)[0]!;
      const n = steps.indexOf(s) + 1;
      const t = newTask(r, {
        title: `${n}. ${s.title ?? title(s.instruction, 60)}`,
        assigneeId: roleEmployee(r.def, s.roleKey),
        dependsOn: (s.dependsOn ?? []).map((d) => ids[d]!),
        acceptanceCriteria: s.acceptanceCriteria, requiredEvidence: s.requiredEvidence,
        description: `${header(r)}\n\nStep ${n} of ${steps.length} ("${s.key}"):\n${s.instruction}`,
      });
      ids[s.key] = t.id;
    }
    r.setState({ taskIds: ids });
  },

  evaluate(r) {
    return tasksOutcome(r, Object.values(r.run.state.taskIds ?? {}), 'step');
  },
};
