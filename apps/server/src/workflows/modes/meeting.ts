import { getMeeting } from '../../meetings/repo';
import type { ModeHandler, RunCtx } from './types';

const MAX_MEETING_TIMEOUT_MS = 24 * 3_600_000;
const DEBATE_BRIEF = 'This is a technical debate: take a clear position, challenge the others\' claims with reasons, and name the points you still disagree on.';

const meeting = (r: RunCtx) => (r.run.state.meetingId ? getMeeting(r.ctx.db, r.run.state.meetingId) : undefined);

/** Meeting and debate: a real meeting of the meetings engine, tagged to the run; the run ends with the meeting. */
function meetingMode(debate: boolean): ModeHandler {
  return {
    start() {
      // the meetings engine starts turns at once, so the meeting is made in launch, after the run is committed
    },

    /** Idempotent: makes the meeting if there is none yet, and starts it if it is still scheduled. */
    launch(r) {
      if (!r.run.state.meetingId) {
        const ids = r.def.roles.map((x) => x.employeeId);
        const chair = r.def.roles.find((x) => x.key === 'chair')?.employeeId ?? ids[0];
        const m = r.ctx.meetings.create({
          title: r.workflow.name.slice(0, 120), type: debate ? 'technical_debate' : r.def.meetingType ?? 'brainstorm',
          objective: debate ? `${r.def.objective}\n\n${DEBATE_BRIEF}` : r.def.objective,
          participantIds: ids, chairId: chair, rounds: r.def.limits.maxRounds ?? (debate ? 2 : undefined),
          timeoutMs: Math.min(r.def.limits.timeoutMs, MAX_MEETING_TIMEOUT_MS),
        });
        r.ctx.db.raw.prepare('UPDATE meetings SET workflow_run_id = ? WHERE id = ?').run(r.run.id, m.id);
        r.setState({ meetingId: m.id });
      }
      if (meeting(r)?.status === 'scheduled') r.ctx.meetings.start(r.run.state.meetingId!);
    },

    evaluate(r) {
      const m = meeting(r);
      if (!m) return undefined;
      if (m.status === 'failed') return { status: 'failed', note: `The meeting failed: ${m.endReason ?? 'no reason given'}.` };
      if (m.status !== 'ended') return undefined;
      if (!debate) return { status: 'completed', note: `The meeting ended (${m.endReason ?? 'ended'}); the summary is in the meeting.` };
      const n = m.summary?.disagreements.length ?? 0;
      return { status: 'completed', note: n ? `The debate ended with ${n} recorded disagreement${n === 1 ? '' : 's'}.` : 'The debate ended: no recorded disagreement.' };
    },

    pause(r, note) {
      const m = meeting(r);
      if (m && (m.status === 'running' || m.status === 'summarizing')) r.ctx.meetings.engine.pause(m.id, note);
    },

    resume(r) {
      const m = meeting(r);
      if (m?.status === 'paused') r.ctx.meetings.resume(m.id);
      else if (m?.status === 'scheduled') r.ctx.meetings.start(m.id);
    },

    stop(r, note) {
      const m = meeting(r);
      if (m && ['scheduled', 'running', 'paused'].includes(m.status)) r.ctx.meetings.engine.end(m.id, note);
    },
  };
}

export const meetingHandler = meetingMode(false);
export const debate = meetingMode(true);
