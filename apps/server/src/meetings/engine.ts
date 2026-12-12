import type { Activity } from '@simployees/shared';
import { ApiError, LimitError } from '../api/errors';
import type { AppContext } from '../context';
import { audit } from '../events/audit';
import { activateForInbox } from '../messaging/delivery';
import { currentSession, setSessionState, type Activation } from '../orchestrator/sessions';
import { getEmployee } from '../org/repo';
import {
  budgetLimit, budgetUsed, getMeeting, insertTurn, listTurns, now, patchMeeting, type Meeting, type TurnKind,
} from './repo';
import { CONSENSUS_TOKEN } from './prompt';
import { parseSummary, SUMMARY_REASON, TURN_REASON, type StoredSummary } from './summary';

/** The longest text an agent's meeting turn keeps. */
export const AGENT_TURN_MAX_CHARS = 4000;

const conflict = (msg: string) => new ApiError(409, 'conflict', msg);
const TERMINAL = new Set(['done', 'failed', 'cancelled', 'interrupted']);

/**
 * Runs meetings one real turn at a time. Nothing waits in memory: the meeting's round, next speaker and the
 * activation it waits for are in the database, and the meeting moves on when the orchestrator reports that
 * activation settled. A restart therefore loses nothing; boot reconciliation pauses running meetings.
 */
export class MeetingEngine {
  private timers = new Map<string, NodeJS.Timeout>();
  /** Task 18 wires this to save the summary as company knowledge. */
  onMeetingSummarized: (m: Meeting) => void = () => {};

  constructor(private ctx: AppContext) {
    ctx.orchestrator.onSettled((act, finalText) => this.onSettled(act, finalText));
  }

  // ---- controls ---------------------------------------------------------------------------

  start(id: string): Meeting {
    const m = this.meeting(id);
    if (m.status !== 'scheduled') throw conflict(`The meeting is ${m.status}; only a scheduled meeting can start.`);
    const ts = now();
    patchMeeting(this.ctx.db, id, { status: 'running', startedAt: ts, runningSince: ts });
    this.ctx.bus.emit({ type: 'meeting.started', payload: { meetingId: id, title: m.title, participants: m.participants } });
    audit(this.ctx.db, 'ceo', 'meeting.start', id);
    this.enterRoom(id);
    this.armTimer(id);
    this.scheduleNext(id);
    return this.meeting(id);
  }

  /** Lets the turn in progress finish and schedules nothing after it. */
  pause(id: string, note?: string): Meeting {
    const m = this.meeting(id);
    if (m.status !== 'running' && m.status !== 'summarizing') throw conflict(`The meeting is ${m.status} and cannot be paused.`);
    this.stopClock(id);
    this.cancelQueued(m);
    this.setStatus(id, 'paused');
    if (note) this.system(id, note);
    this.leaveRoom(id);
    return this.meeting(id);
  }

  resume(id: string): Meeting {
    const m = this.meeting(id);
    if (m.status !== 'paused') throw conflict(`The meeting is ${m.status}; only a paused meeting can resume.`);
    patchMeeting(this.ctx.db, id, { runningSince: now() });
    if (m.endReason) {
      this.setStatus(id, 'summarizing');
      this.beginSummary(id);
      return this.meeting(id);
    }
    this.setStatus(id, 'running');
    this.enterRoom(id);
    this.armTimer(id);
    this.scheduleNext(id);
    return this.meeting(id);
  }

  /** Stops the discussion: the turn in progress finishes, then the chair writes the summary. */
  end(id: string, reason = 'ended by the CEO'): Meeting {
    const m = this.meeting(id);
    if (m.status === 'scheduled') {
      patchMeeting(this.ctx.db, id, { endReason: reason, endedAt: now() });
      this.setStatus(id, 'ended');
      this.ctx.bus.emit({ type: 'meeting.ended', payload: { meetingId: id, status: 'ended', reason } });
      return this.meeting(id);
    }
    if (m.status !== 'running' && m.status !== 'paused') throw conflict(`The meeting is already ${m.status}.`);
    this.stopClock(id);
    patchMeeting(this.ctx.db, id, { endReason: reason });
    this.system(id, `The meeting is ending: ${reason}.`);
    this.cancelQueued(m);
    this.setStatus(id, 'summarizing');
    this.beginSummary(id);
    return this.meeting(id);
  }

  decide(id: string): Meeting {
    return this.end(id, 'the CEO asked for a final decision');
  }

  /** The CEO speaks; the next speaker reads it in the transcript. Counts against the message budget. */
  say(id: string, text: string): Meeting {
    const m = this.meeting(id);
    if (!['scheduled', 'running', 'paused'].includes(m.status)) throw conflict(`The meeting is ${m.status}.`);
    // a speaker turn already asked for will also count, so it is reserved
    const pending = m.currentActivationId && m.status !== 'summarizing' ? 1 : 0;
    if (budgetUsed(this.ctx.db, id) + pending >= budgetLimit(m)) {
      throw new LimitError(`This meeting used its message budget of ${budgetLimit(m)}. End it or request a decision.`);
    }
    this.turn(m, 'ceo', 'ceo', text);
    return this.meeting(id);
  }

  /** Stop-all: every running meeting pauses before the turns are halted, so nothing is skipped or rescheduled. */
  pauseAll(reason: string): number {
    const ids = (this.ctx.db.raw.prepare("SELECT id FROM meetings WHERE status IN ('running', 'summarizing')").all() as { id: string }[]);
    for (const { id } of ids) this.pause(id, `Paused: ${reason}.`);
    return ids.length;
  }

  /** At boot no turn is running: meetings that were running are paused, never resumed on their own. */
  reconcileOnBoot(): number {
    // a meeting paused while a turn ran still points at that turn; it is gone now, so Resume and End must not wait for it
    this.ctx.db.raw.prepare("UPDATE meetings SET current_activation_id = NULL WHERE status = 'paused' AND current_activation_id IS NOT NULL").run();
    const ids = this.ctx.db.raw.prepare("SELECT id FROM meetings WHERE status IN ('running', 'summarizing')").all() as { id: string }[];
    for (const { id } of ids) {
      this.stopClock(id);
      patchMeeting(this.ctx.db, id, { currentActivationId: null });
      this.setStatus(id, 'paused');
      this.system(id, 'Paused: the server restarted while the meeting was running. Resume it to continue.');
      this.leaveRoom(id);
    }
    return ids.length;
  }

  close(): void {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }

  // ---- turn-taking ------------------------------------------------------------------------

  /** Asks the next speaker, skipping anyone who cannot take a turn; ends the meeting when a limit is reached. */
  private scheduleNext(id: string): void {
    for (;;) {
      const m = this.meeting(id);
      if (m.status !== 'running' || m.currentActivationId) return;
      if (m.currentRound > m.maxRounds) return void this.end(id, m.maxRounds === 1 ? 'the only round is done' : `all ${m.maxRounds} rounds are done`);
      if (budgetUsed(this.ctx.db, id) >= budgetLimit(m)) return void this.end(id, `the message budget of ${budgetLimit(m)} was reached`);
      const speakerId = m.participants[m.nextIndex]!;
      const emp = getEmployee(this.ctx.db, speakerId);
      const act = emp?.status === 'active'
        ? this.ctx.orchestrator.enqueue({
          employeeId: speakerId, reason: TURN_REASON, refType: 'meeting', refId: id, priority: 'high',
          input: `Meeting turn: ${m.title}`,
        })
        : null;
      if (act) {
        patchMeeting(this.ctx.db, id, { currentActivationId: act.id });
        return;
      }
      const why = !emp ? 'no longer employed' : emp.status !== 'active' ? `${emp.status}` : 'activation limit reached';
      this.system(id, `${emp?.name ?? speakerId} could not contribute (${why}).`);
      if (!this.advance(id)) return;
    }
  }

  /** Moves to the next speaker. Returns false when the meeting failed because nobody could speak in a round. */
  private advance(id: string): boolean {
    const m = this.meeting(id);
    const wrap = m.nextIndex + 1 >= m.participants.length;
    patchMeeting(this.ctx.db, id, { nextIndex: wrap ? 0 : m.nextIndex + 1, currentRound: wrap ? m.currentRound + 1 : m.currentRound });
    if (!wrap || m.status !== 'running') return true;
    const spoke = listTurns(this.ctx.db, id).some((t) => t.kind === 'agent' && t.round === m.currentRound);
    if (spoke) return true;
    this.fail(id, `no participant could contribute in round ${m.currentRound}`);
    return false;
  }

  private onSettled(act: Activation, finalText: string): void {
    if (act.refType !== 'meeting' || !act.refId || !TERMINAL.has(act.status)) return;
    const m = getMeeting(this.ctx.db, act.refId);
    if (!m || m.currentActivationId !== act.id) return;
    patchMeeting(this.ctx.db, m.id, { currentActivationId: null });
    if (act.reason === SUMMARY_REASON) return this.finishSummary(m.id, act, finalText);

    const text = finalText.trim();
    const name = getEmployee(this.ctx.db, act.employeeId)?.name ?? act.employeeId;
    if (act.status === 'done' && text) {
      this.turn(m, act.employeeId, 'agent', text, act.id);
    } else if (act.status === 'cancelled' && m.status !== 'running') {
      // stopped by a pause, stop-all or the end: the same speaker is asked again on resume
      if (m.status === 'summarizing') this.beginSummary(m.id);
      return;
    } else {
      this.system(m.id, `${name} could not contribute (${act.status === 'done' ? 'gave an empty reply' : act.error ?? act.status}).`);
    }
    const round = m.currentRound;
    if (!this.advance(m.id)) return;
    activateForInbox(this.ctx, act.employeeId); // messages that arrived during the meeting turn
    const after = this.meeting(m.id);
    if (after.status === 'running') {
      this.enterRoom(m.id, [act.employeeId]);
      if (round >= 2 && this.consensus(after, round)) return void this.end(m.id, 'a majority reached consensus');
      this.scheduleNext(m.id);
    } else if (after.status === 'summarizing') {
      this.beginSummary(m.id);
    }
  }

  private consensus(m: Meeting, round: number): boolean {
    const agreed = new Set(listTurns(this.ctx.db, m.id)
      .filter((t) => t.kind === 'agent' && t.round === round && t.text.includes(CONSENSUS_TOKEN)).map((t) => t.speakerId));
    return agreed.size > m.participants.length / 2;
  }

  // ---- summary and the end ----------------------------------------------------------------

  private beginSummary(id: string): void {
    const m = this.meeting(id);
    if (m.status !== 'summarizing' || m.currentActivationId) return;
    if (!listTurns(this.ctx.db, id).some((t) => t.kind === 'agent')) return this.finish(id, null, false);
    // the chair writes it; if the chair cannot (archived, paused), the first participant who can does, with a note
    const chair = getEmployee(this.ctx.db, m.chairId);
    const writer = chair?.status === 'active' ? chair
      : m.participants.map((p) => getEmployee(this.ctx.db, p)).find((e) => e?.status === 'active');
    if (writer && writer.id !== m.chairId) {
      this.system(id, `${writer.name} writes the summary because the chair ${chair?.name ?? m.chairId} is ${chair?.status ?? 'gone'}.`);
    }
    const act = writer
      ? this.ctx.orchestrator.enqueue({
        employeeId: writer.id, reason: SUMMARY_REASON, refType: 'meeting', refId: id, priority: 'high', input: `Meeting summary: ${m.title}`,
      })
      : null;
    if (!act) {
      const why = writer ? `${writer.name} could not take the summary turn (activation limit reached)` : 'no participant is available to write it';
      this.system(id, `No summary: ${why}.`);
      return this.finish(id, this.noSummary(why), true);
    }
    patchMeeting(this.ctx.db, id, { currentActivationId: act.id });
  }

  private finishSummary(id: string, act: Activation, finalText: string): void {
    const m = this.meeting(id);
    if (act.status === 'cancelled' && m.status === 'paused') return; // resumes into a new summary turn
    if (act.status !== 'done' || !finalText.trim()) {
      return this.finish(id, this.noSummary(act.status === 'done' ? 'the summary turn gave an empty reply' : act.error ?? act.status), true, act.employeeId);
    }
    const { summary, parseFailed } = parseSummary(finalText);
    this.finish(id, summary, parseFailed, act.employeeId);
  }

  private noSummary(why: string): StoredSummary {
    return { summary: `No summary: ${why}.`, decisions: [], disagreements: [], actionItems: [] };
  }

  private finish(id: string, summary: StoredSummary | null, parseFailed: boolean, writerId?: string): void {
    this.stopClock(id);
    patchMeeting(this.ctx.db, id, { summary, summaryParseFailed: parseFailed, endedAt: now() });
    this.setStatus(id, 'ended');
    const m = this.meeting(id);
    if (summary) this.post(m, writerId ?? 'system', `Summary: ${summary.summary}`, writerId ? 'decision' : 'system');
    this.leaveRoom(id);
    this.ctx.bus.emit({ type: 'meeting.ended', payload: { meetingId: id, status: 'ended', reason: m.endReason, summaryParseFailed: parseFailed } });
    if (summary && !parseFailed) {
      try { this.onMeetingSummarized(m); } catch { /* a knowledge hook never breaks the meeting */ }
    }
  }

  private fail(id: string, reason: string): void {
    this.stopClock(id);
    patchMeeting(this.ctx.db, id, { endReason: reason, endedAt: now() });
    this.system(id, `The meeting failed: ${reason}.`);
    this.setStatus(id, 'failed');
    this.leaveRoom(id);
    this.ctx.bus.emit({ type: 'meeting.ended', payload: { meetingId: id, status: 'failed', reason } });
  }

  // ---- clock ------------------------------------------------------------------------------

  private armTimer(id: string): void {
    const m = this.meeting(id);
    clearTimeout(this.timers.get(id));
    const left = Math.max(0, m.timeoutMs - m.elapsedMs);
    this.timers.set(id, setTimeout(() => this.onTimeout(id), left));
  }

  /** Banks the running time and clears the timer (pause, end, restart). */
  private stopClock(id: string): void {
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    const m = getMeeting(this.ctx.db, id);
    if (!m?.runningSince) return;
    patchMeeting(this.ctx.db, id, { elapsedMs: m.elapsedMs + Math.max(0, Date.now() - Date.parse(m.runningSince)), runningSince: null });
  }

  private onTimeout(id: string): void {
    this.timers.delete(id);
    try {
      const m = getMeeting(this.ctx.db, id);
      if (m?.status !== 'running') return;
      this.system(id, `Time limit of ${Math.round(m.timeoutMs / 1000)} s reached.`);
      this.end(id, 'the time limit was reached');
    } catch {
      // the database may be closing
    }
  }

  // ---- records ----------------------------------------------------------------------------

  private turn(m: Meeting, speakerId: string, kind: TurnKind, raw: string, activationId: string | null = null): void {
    // an agent's turn is capped: speakers are asked for under 200 words, and an unbounded turn crowds the transcript
    const text = kind === 'agent' && raw.length > AGENT_TURN_MAX_CHARS ? `${raw.slice(0, AGENT_TURN_MAX_CHARS)}… (cut)` : raw;
    const round = Math.min(m.currentRound, m.maxRounds);
    const msg = this.post(m, speakerId, text, kind === 'system' ? 'system' : 'chat');
    const t = insertTurn(this.ctx.db, { meetingId: m.id, round, speakerId, kind, text, activationId, messageId: msg?.id ?? null });
    this.ctx.bus.emit({
      type: 'meeting.turn', ...(speakerId.startsWith('emp_') ? { employeeId: speakerId } : {}),
      payload: { meetingId: m.id, turnId: t.id, round, speakerId, kind, preview: text.slice(0, 200) },
    });
  }

  private system(id: string, text: string): void {
    this.turn(this.meeting(id), 'system', 'system', text);
  }

  private post(m: Meeting, senderId: string, body: string, type: 'chat' | 'system' | 'decision') {
    if (!m.channelId || !m.threadId) return undefined;
    return this.ctx.messaging.post({ channelId: m.channelId, threadId: m.threadId, senderId, body: body.slice(0, 8000), type });
  }

  private setStatus(id: string, status: Meeting['status']): void {
    patchMeeting(this.ctx.db, id, { status });
    this.ctx.bus.emit({ type: 'meeting.updated', payload: { meetingId: id, status } });
  }

  private cancelQueued(m: Meeting): void {
    if (!m.currentActivationId) return;
    const r = this.ctx.db.raw.prepare("UPDATE activations SET status = 'cancelled', ended_at = ?, error = 'meeting stopped' WHERE id = ? AND status = 'queued'")
      .run(now(), m.currentActivationId);
    if (!r.changes) return;
    patchMeeting(this.ctx.db, m.id, { currentActivationId: null });
    const act = this.ctx.db.raw.prepare('SELECT employee_id FROM activations WHERE id = ?').get(m.currentActivationId) as { employee_id: string };
    activateForInbox(this.ctx, act.employee_id); // messages that arrived while the meeting turn was queued
  }

  // ---- the office -------------------------------------------------------------------------

  /**
   * Participants are in the meeting room while it runs (their own turns show their real activity). Only the activity of
   * an existing session changes: no session is started and no status is touched; paused or archived people stay away.
   */
  private enterRoom(id: string, only?: string[]): void {
    for (const p of only ?? this.meeting(id).participants) {
      if (getEmployee(this.ctx.db, p)?.status !== 'active') continue;
      this.setActivity(p, 'meeting', (s) => s.status !== 'running' && s.status !== 'waiting_approval');
    }
  }

  private leaveRoom(id: string): void {
    for (const p of this.meeting(id).participants) this.setActivity(p, 'idle', (s) => s.activity === 'meeting');
  }

  private setActivity(employeeId: string, activity: Activity, when: (s: { status: string; activity: Activity }) => boolean): void {
    const s = currentSession(this.ctx, employeeId);
    if (s && when(s)) setSessionState(this.ctx, s.id, { activity });
  }

  private meeting(id: string): Meeting {
    const m = getMeeting(this.ctx.db, id);
    if (!m) throw new ApiError(404, 'not_found', 'meeting not found');
    return m;
  }
}
