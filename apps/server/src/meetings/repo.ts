import type { MeetingStatus, MeetingType } from '@simployees/shared';
import type { Db } from '../db/db';
import type { StoredSummary } from './summary';

export interface Meeting {
  id: string; title: string; type: MeetingType; objective: string; status: MeetingStatus; chairId: string;
  maxRounds: number; timeoutMs: number; channelId: string | null; threadId: string | null;
  summary: StoredSummary | null; summaryParseFailed: boolean; currentRound: number; nextIndex: number;
  currentActivationId: string | null; endReason: string | null; elapsedMs: number; runningSince: string | null;
  createdAt: string; startedAt: string | null; endedAt: string | null;
  /** Employee ids in speaking order. */
  participants: string[];
  /** Set only on demo-company rows: not real agent work. */
  simulated?: boolean;
}

export type TurnKind = 'agent' | 'ceo' | 'system';
export interface MeetingTurn {
  id: number; meetingId: string; round: number; speakerId: string; kind: TurnKind; text: string;
  activationId: string | null; messageId: string | null; ts: string;
}

type Row = Record<string, any>;
export const now = () => new Date().toISOString();

function toMeeting(db: Db, r: Row): Meeting {
  return {
    id: r.id, title: r.title, type: r.type, objective: r.objective, status: r.status, chairId: r.chair_id,
    maxRounds: r.max_rounds, timeoutMs: r.timeout_ms, channelId: r.channel_id, threadId: r.thread_id,
    summary: r.summary ? JSON.parse(r.summary) : null, summaryParseFailed: !!r.summary_parse_failed,
    // the counter runs one past the last round when the loop wraps; only a meeting still in play needs the raw value
    currentRound: r.status === 'ended' || r.status === 'failed' ? Math.min(r.current_round, r.max_rounds) : r.current_round, nextIndex: r.next_index, currentActivationId: r.current_activation_id,
    endReason: r.end_reason, elapsedMs: r.elapsed_ms, runningSince: r.running_since, createdAt: r.created_at,
    startedAt: r.started_at, endedAt: r.ended_at, ...(r.simulated ? { simulated: true } : {}),
    participants: (db.raw.prepare('SELECT employee_id FROM meeting_participants WHERE meeting_id = ? ORDER BY position')
      .all(r.id) as Row[]).map((p) => p.employee_id),
  };
}

const toTurn = (r: Row): MeetingTurn => ({
  id: r.id, meetingId: r.meeting_id, round: r.round, speakerId: r.speaker_id, kind: r.kind, text: r.text,
  activationId: r.activation_id, messageId: r.message_id, ts: r.ts,
});

export function getMeeting(db: Db, id: string): Meeting | undefined {
  const r = db.raw.prepare('SELECT * FROM meetings WHERE id = ?').get(id) as Row | undefined;
  return r && toMeeting(db, r);
}

export function listMeetings(db: Db): Meeting[] {
  return (db.raw.prepare('SELECT * FROM meetings ORDER BY created_at DESC, rowid DESC').all() as Row[]).map((r) => toMeeting(db, r));
}

export function insertMeeting(db: Db, m: Pick<Meeting, 'id' | 'title' | 'type' | 'objective' | 'chairId' | 'maxRounds' | 'timeoutMs' | 'channelId' | 'threadId' | 'participants'>): void {
  db.raw.prepare(
    `INSERT INTO meetings (id, title, type, objective, chair_id, max_rounds, timeout_ms, channel_id, thread_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(m.id, m.title, m.type, m.objective, m.chairId, m.maxRounds, m.timeoutMs, m.channelId, m.threadId, now());
  const add = db.raw.prepare('INSERT INTO meeting_participants (meeting_id, employee_id, position) VALUES (?, ?, ?)');
  m.participants.forEach((p, i) => add.run(m.id, p, i));
}

const COLUMNS: Record<string, string> = {
  status: 'status', summary: 'summary', summaryParseFailed: 'summary_parse_failed', currentRound: 'current_round',
  nextIndex: 'next_index', currentActivationId: 'current_activation_id', endReason: 'end_reason', elapsedMs: 'elapsed_ms',
  runningSince: 'running_since', startedAt: 'started_at', endedAt: 'ended_at',
};

export type MeetingPatch = Partial<Pick<Meeting, 'status' | 'summary' | 'summaryParseFailed' | 'currentRound' | 'nextIndex' |
  'currentActivationId' | 'endReason' | 'elapsedMs' | 'runningSince' | 'startedAt' | 'endedAt'>>;

export function patchMeeting(db: Db, id: string, patch: MeetingPatch): void {
  const keys = Object.keys(patch) as (keyof MeetingPatch)[];
  if (!keys.length) return;
  const value = (k: keyof MeetingPatch) => {
    const v = patch[k];
    if (k === 'summary') return v ? JSON.stringify(v) : null;
    if (typeof v === 'boolean') return v ? 1 : 0;
    return (v ?? null) as string | number | null;
  };
  db.raw.prepare(`UPDATE meetings SET ${keys.map((k) => `${COLUMNS[k]} = ?`).join(', ')} WHERE id = ?`)
    .run(...keys.map(value), id);
}

export function insertTurn(db: Db, t: Omit<MeetingTurn, 'id' | 'ts'>): MeetingTurn {
  const r = db.raw.prepare(
    'INSERT INTO meeting_turns (meeting_id, round, speaker_id, kind, text, activation_id, message_id, ts) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(t.meetingId, t.round, t.speakerId, t.kind, t.text, t.activationId, t.messageId, now());
  return toTurn(db.raw.prepare('SELECT * FROM meeting_turns WHERE id = ?').get(r.lastInsertRowid) as Row);
}

export function listTurns(db: Db, meetingId: string): MeetingTurn[] {
  return (db.raw.prepare('SELECT * FROM meeting_turns WHERE meeting_id = ? ORDER BY id').all(meetingId) as Row[]).map(toTurn);
}

/** Turns that count against the message budget: contributions and the CEO's words, not system notes. */
export function budgetUsed(db: Db, meetingId: string): number {
  const r = db.raw.prepare("SELECT COUNT(*) AS n FROM meeting_turns WHERE meeting_id = ? AND kind IN ('agent', 'ceo')").get(meetingId) as { n: number };
  return r.n;
}

export const budgetLimit = (m: Meeting) => m.participants.length * m.maxRounds + 4;
