import { newId, type SimployeesEvent } from '@simployees/shared';
import type { Db } from '../db/db';
import { redact } from './redact';

type Row = {
  seq: number; id: string; ts: string; type: string;
  employee_id: string | null; session_id: string | null; simulated: number; payload: string;
};

function fromRow(r: Row): SimployeesEvent {
  const e: SimployeesEvent = { id: r.id, seq: r.seq, ts: r.ts, type: r.type as SimployeesEvent['type'], payload: JSON.parse(r.payload) };
  if (r.employee_id) e.employeeId = r.employee_id;
  if (r.session_id) e.sessionId = r.session_id;
  if (r.simulated) e.simulated = true;
  return e;
}

export class EventBus {
  private subs = new Set<(e: SimployeesEvent) => void>();

  /** `simulated`: every event is marked simulated (the demo company's bus). */
  constructor(private db: Db, private opts: { simulated?: boolean } = {}) {}

  emit(event: Omit<SimployeesEvent, 'id' | 'seq' | 'ts'>): SimployeesEvent {
    const input = this.opts.simulated ? { ...event, simulated: true } : event;
    const id = newId('evt');
    const ts = new Date().toISOString();
    const payload = redact(input.payload) as Record<string, unknown>;
    const res = this.db.raw
      .prepare('INSERT INTO events (id, ts, type, employee_id, session_id, simulated, payload) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, ts, input.type, input.employeeId ?? null, input.sessionId ?? null, input.simulated ? 1 : 0, JSON.stringify(payload));
    const e: SimployeesEvent = { id, seq: Number(res.lastInsertRowid), ts, type: input.type, payload };
    if (input.employeeId) e.employeeId = input.employeeId;
    if (input.sessionId) e.sessionId = input.sessionId;
    if (input.simulated) e.simulated = true;
    for (const fn of [...this.subs]) {
      try {
        fn(e);
      } catch {
        // a faulty subscriber must not affect others or the emitter
      }
    }
    return e;
  }

  subscribe(fn: (e: SimployeesEvent) => void): () => void {
    this.subs.add(fn);
    return () => this.subs.delete(fn);
  }

  latestSeq(): number {
    const r = this.db.raw.prepare('SELECT MAX(seq) AS m FROM events').get() as { m: number | null };
    return r.m ?? 0;
  }

  since(seq: number, limit = 500): SimployeesEvent[] {
    const rows = this.db.raw
      .prepare('SELECT * FROM events WHERE seq > ? ORDER BY seq LIMIT ?')
      .all(seq, limit) as Row[];
    return rows.map(fromRow);
  }

  /** The newest `limit` events of one session, oldest first. */
  forSession(sessionId: string, limit = 1000): SimployeesEvent[] {
    const rows = this.db.raw
      .prepare('SELECT * FROM (SELECT * FROM events WHERE session_id = ? ORDER BY seq DESC LIMIT ?) ORDER BY seq')
      .all(sessionId, limit) as Row[];
    return rows.map(fromRow);
  }

  /** The newest `limit` events of one employee after `since`, oldest first. */
  forEmployee(employeeId: string, since = 0, limit = 500): SimployeesEvent[] {
    const rows = this.db.raw
      .prepare('SELECT * FROM (SELECT * FROM events WHERE employee_id = ? AND seq > ? ORDER BY seq DESC LIMIT ?) ORDER BY seq')
      .all(employeeId, since, limit) as Row[];
    return rows.map(fromRow);
  }
}
