import { z } from 'zod';
import { matchEmployeesByName, MEETING_TYPES, newId, type Employee } from '@simployees/shared';
import { ApiError, invalid, notFound } from '../api/errors';
import type { AppContext } from '../context';
import { audit } from '../events/audit';
import { insertChannel, insertThread } from '../messaging/repo';
import { getDepartment, getEmployee, listEmployees } from '../org/repo';
import type { Task } from '../tasks/repo';
import { getSettings } from '../settings';
import { MeetingEngine } from './engine';
import { budgetLimit, budgetUsed, getMeeting, insertMeeting, listMeetings, listTurns, patchMeeting, type Meeting, type MeetingTurn } from './repo';
import { senderLabel } from '../messaging/delivery';

export const MAX_PARTICIPANTS = 6;
export const MAX_ROUNDS = 5;
const Id = z.string().min(1).max(100);

export const NewMeetingSchema = z.object({
  title: z.string().trim().min(1).max(120),
  type: z.enum(MEETING_TYPES),
  objective: z.string().trim().min(1).max(4000),
  participantIds: z.array(Id).max(20).default([]),
  departmentIds: z.array(Id).max(10).default([]),
  rounds: z.number().int().min(1).max(MAX_ROUNDS).optional(),
  chairId: Id.optional(),
  timeoutMs: z.number().int().min(100).max(24 * 3_600_000).optional(),
}).strict();
export type NewMeeting = z.input<typeof NewMeetingSchema>;

export interface MeetingDetail { meeting: Meeting; turns: MeetingTurn[]; budget: { used: number; limit: number } }

const slug = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 40) || 'meeting';

/** Meetings: setup, the CEO's controls (delegated to the engine) and turning action items into tasks. */
export class MeetingService {
  readonly engine: MeetingEngine;

  constructor(private ctx: AppContext) {
    this.engine = new MeetingEngine(ctx);
  }

  /** Task 18 sets this to save summaries as knowledge. */
  set onMeetingSummarized(fn: (m: Meeting) => void) { this.engine.onMeetingSummarized = fn; }

  create(input: NewMeeting): Meeting {
    const v = NewMeetingSchema.parse(input);
    const { db } = this.ctx;
    const ids: string[] = [];
    const add = (e: Employee | undefined, given: string) => {
      if (!e) throw notFound(`employee ${given}`);
      if (e.status === 'archived') throw invalid(`${e.name} is archived and cannot join a meeting`);
      if (!ids.includes(e.id)) ids.push(e.id);
    };
    for (const p of v.participantIds) add(getEmployee(db, p), p);
    for (const d of v.departmentIds) {
      const dep = getDepartment(db, d);
      if (!dep) throw notFound(`department ${d}`);
      for (const e of listEmployees(db).filter((x) => x.departmentId === dep.id)) add(e, e.id);
    }
    if (ids.length < 2) throw invalid('A meeting needs at least 2 employees.');
    if (ids.length > MAX_PARTICIPANTS) {
      throw invalid(`A meeting can have at most ${MAX_PARTICIPANTS} participants; this invitation names ${ids.length}. Invite fewer people or a smaller department.`);
    }
    const chairId = v.chairId ?? ids[0]!;
    if (!ids.includes(chairId)) throw invalid('The chair must be one of the participants.');
    const s = getSettings(db);
    const id = newId('mtg');
    db.tx(() => {
      const channel = insertChannel(db, `#meeting-${slug(v.title)}-${id.slice(4, 12)}`, 'meeting', id, ['ceo', ...ids]);
      const thread = insertThread(db, { channelId: channel.id, subject: v.title });
      insertMeeting(db, {
        id, title: v.title, type: v.type, objective: v.objective, chairId, participants: ids,
        maxRounds: v.rounds ?? Math.min(s.meetingMaxRounds, MAX_ROUNDS), timeoutMs: v.timeoutMs ?? s.meetingTimeoutMs,
        channelId: channel.id, threadId: thread.id,
      });
    });
    audit(db, 'ceo', 'meeting.create', id, { participants: ids, type: v.type });
    this.ctx.bus.emit({ type: 'meeting.updated', payload: { meetingId: id, status: 'scheduled' } });
    return this.meeting(id);
  }

  list(): Meeting[] { return listMeetings(this.ctx.db); }

  get(id: string): MeetingDetail {
    const meeting = this.meeting(id);
    return { meeting, turns: listTurns(this.ctx.db, id), budget: { used: budgetUsed(this.ctx.db, id), limit: budgetLimit(meeting) } };
  }

  start(id: string) { return this.engine.start(id); }
  pause(id: string) { return this.engine.pause(id, 'Paused by the CEO.'); }
  resume(id: string) { return this.engine.resume(id); }
  end(id: string) { return this.engine.end(id); }
  decide(id: string) { return this.engine.decide(id); }
  say(id: string, text: string) { return this.engine.say(id, text); }

  /**
   * Turns action item `index` into a task assigned to its owner (normal task flow). The owner name is matched among
   * the participants first, then everyone; no single match is a 400 naming the candidates. Converted once only.
   */
  actionItemToTask(id: string, index: number): { task: Task; meeting: Meeting } {
    const m = this.meeting(id);
    const item = m.summary?.actionItems[index];
    if (!item) throw notFound('action item');
    if (item.taskId) throw new ApiError(409, 'conflict', `This action item is already task ${item.taskId}.`);
    const owner = this.resolveOwner(m, item.ownerName);
    const task = this.ctx.tasks.create({
      title: item.title.slice(0, 200),
      // the title comes from the minutes the chair (an agent) wrote: say so; the task text quotes it
      description: `Action item from the minutes of the meeting "${m.title}" (${m.id}), written by ${senderLabel(this.ctx, m.chairId)}; the CEO turned it into this task.\nObjective: ${m.objective}`,
      assigneeId: owner.id,
    }, 'ceo');
    if (task.status === 'assigned') this.ctx.orchestrator.wakeStopped(owner.id); // the CEO's own action (I2)
    const fresh = this.meeting(id);
    const actionItems = fresh.summary!.actionItems.map((a, i) => (i === index ? { ...a, taskId: task.id } : a));
    patchMeeting(this.ctx.db, id, { summary: { ...fresh.summary!, actionItems } });
    audit(this.ctx.db, 'ceo', 'meeting.action_item.to_task', id, { index, taskId: task.id, ownerId: owner.id });
    this.ctx.bus.emit({ type: 'meeting.updated', payload: { meetingId: id, status: fresh.status, taskId: task.id } });
    return { task, meeting: this.meeting(id) };
  }

  private resolveOwner(m: Meeting, ownerName: string): Employee {
    const everyone = listEmployees(this.ctx.db);
    const inMeeting = everyone.filter((e) => m.participants.includes(e.id));
    for (const pool of [inMeeting, everyone]) {
      const hits = matchEmployeesByName(pool, ownerName);
      if (hits.length === 1) return hits[0]!;
      if (hits.length > 1) throw invalid(`The owner "${ownerName}" could be ${hits.map((h) => h.name).join(' or ')}. Assign the task yourself.`);
    }
    const names = inMeeting.map((e) => e.name).join(', ');
    throw invalid(`No employee is called "${ownerName}". Candidates from the meeting: ${names}. Assign the task yourself.`);
  }

  private meeting(id: string): Meeting {
    const m = getMeeting(this.ctx.db, id);
    if (!m) throw notFound('meeting');
    return m;
  }
}
