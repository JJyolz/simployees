import { getTask } from '../../tasks/repo';
import { runFindings } from '../repo';
import { header, newTask, roleEmployee, tasksOutcome, title, type ModeHandler } from './types';
import { senderLabel } from '../../messaging/delivery';
import { quoteUntrusted } from '../../security/untrusted';

/**
 * Research: one independent task per researcher, who publishes findings with sources (publish_finding). When every
 * research task is finished, a synthesis task is created whose whole input is the run's own findings (found by the
 * run id stored on each finding), so nothing else the company knows leaks in.
 */
export const research: ModeHandler = {
  start(r) {
    const researchers = r.def.roles.filter((x) => x.key !== 'synthesizer');
    const ids = researchers.map((x) => newTask(r, {
      title: `Research (${x.key}): ${title(r.def.objective, 60)}`, assigneeId: x.employeeId,
      description: [
        header(r),
        'Investigate the objective on your own; other researchers work on it independently. Publish every finding with publish_finding, '
          + 'with the sources it rests on. Separate facts from guesses. Then call report_completion with a short summary.',
      ].join('\n\n'),
    }).id);
    r.setState({ research: { taskIds: ids, synthesisTaskId: null } });
  },

  evaluate(r) {
    const s = r.run.state.research!;
    if (s.synthesisTaskId) {
      const t = getTask(r.ctx.db, s.synthesisTaskId);
      if (t?.status === 'completed') return { status: 'completed', note: 'The synthesis is approved.' };
      if (t?.status === 'failed' || t?.status === 'cancelled') return { status: 'failed', note: `The synthesis task is ${t.status}.` };
      return undefined;
    }
    const done = tasksOutcome(r, s.taskIds, 'research task');
    if (!done) return undefined;
    if (done.status === 'failed') return done;
    const findings = runFindings(r.ctx.db, r.run.id);
    if (!findings.length) return { status: 'failed', note: 'The researchers published no findings, so there is nothing to synthesize.' };
    // each finding is quoted under a line Simployees writes, so a finding cannot forge another finding's author line (SEC-2)
    const body = findings.map((f) => `Finding ${f.id} by ${senderLabel(r.ctx, f.createdBy)}:\n${quoteUntrusted(`${f.title}\n${f.body}`)}`).join('\n\n');
    const t = newTask(r, {
      title: `Synthesis: ${title(r.def.objective, 60)}`, assigneeId: roleEmployee(r.def, 'synthesizer'), dependsOn: s.taskIds,
      description: `${header(r)}\n\nWrite the synthesis using ONLY the ${findings.length} findings below; cite each by its id. Each finding is quoted (with "> ") under the line that names its author. Say where they agree, where they conflict and what is still unknown. Then call report_completion with the synthesis.\n\n${body}`,
    });
    r.setState({ research: { ...s, synthesisTaskId: t.id } });
    return undefined;
  },
};
