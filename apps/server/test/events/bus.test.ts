import { describe, it, expect } from 'vitest';
import { openDb } from '../../src/db/db';
import { migrate } from '../../src/db/migrate';
import { EventBus } from '../../src/events/bus';
import { audit } from '../../src/events/audit';

function setup() {
  const db = openDb(':memory:');
  migrate(db);
  return { db, bus: new EventBus(db) };
}

describe('EventBus', () => {
  it('persists events with increasing seq', () => {
    const { bus } = setup();
    const a = bus.emit({ type: 'system.notice', payload: { n: 1 } });
    const b = bus.emit({ type: 'system.notice', payload: { n: 2 }, employeeId: 'emp_1', sessionId: 'ses_1', simulated: true });
    expect(a.id).toMatch(/^evt_/);
    expect(b.seq).toBeGreaterThan(a.seq);
    const all = bus.since(0);
    expect(all).toHaveLength(2);
    expect(all[1]).toEqual(b);
    expect(all[0]!.simulated).toBeFalsy();
    expect(bus.since(a.seq)).toEqual([b]);
    expect(bus.since(0, 1)).toHaveLength(1);
  });
  it('delivers to subscribers; unsubscribe stops', () => {
    const { bus } = setup();
    const got: number[] = [];
    const off = bus.subscribe((e) => got.push(e.seq));
    bus.emit({ type: 'system.notice', payload: {} });
    off();
    bus.emit({ type: 'system.notice', payload: {} });
    expect(got).toHaveLength(1);
  });
  it('a throwing subscriber does not break others', () => {
    const { bus } = setup();
    let n = 0;
    bus.subscribe(() => { throw new Error('boom'); });
    bus.subscribe(() => { n++; });
    expect(() => bus.emit({ type: 'system.notice', payload: {} })).not.toThrow();
    expect(n).toBe(1);
  });
  it('redacts payload before persisting and delivering', () => {
    const { bus, db } = setup();
    let seen: any;
    bus.subscribe((e) => (seen = e));
    bus.emit({ type: 'system.notice', payload: { apiKey: 'k', text: 'sk-ant-abc' } });
    expect(bus.since(0)[0]!.payload).toEqual({ apiKey: '***', text: '***' });
    expect(seen.payload).toEqual({ apiKey: '***', text: '***' });
    expect(JSON.stringify(db.raw.prepare('SELECT payload FROM events').all())).not.toContain('sk-ant');
  });
});

describe('audit', () => {
  it('writes a redacted audit row', () => {
    const { db } = setup();
    audit(db, 'emp_1', 'tool.denied', 'path', { token: 'abc', why: 'Authorization: Bearer xyz0123456789abcdef' });
    audit(db, 'emp_1', 'x', 'y');
    const rows = db.raw.prepare('SELECT * FROM audit_log ORDER BY seq').all() as any[];
    expect(rows).toHaveLength(2);
    expect(rows[0].actor).toBe('emp_1');
    expect(JSON.parse(rows[0].detail)).toEqual({ token: '***', why: 'Authorization: Bearer ***' });
    expect(rows[1].detail).toBe('{}');
    expect(rows[0].ts).toMatch(/Z$/);
  });
  it('redacts actor, action and target', () => {
    const { db } = setup();
    audit(db, 'e', 'a', 'curl -H "Authorization: Bearer abc123def456ghi789"');
    const row = db.raw.prepare('SELECT target FROM audit_log').get() as { target: string };
    expect(row.target).not.toContain('abc123def456ghi789');
  });
});
