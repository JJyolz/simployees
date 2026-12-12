import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SimployeesEvent } from '@simployees/shared';
import { EVENT_BUFFER, useEvents } from './store';
import { connectEvents } from './ws';

const ev = (seq: number, type: SimployeesEvent['type'], payload: Record<string, unknown>, employeeId = 'emp_1'): SimployeesEvent =>
  ({ id: `evt_${seq}`, seq, ts: new Date().toISOString(), type, employeeId, payload });

beforeEach(() => {
  useEvents.setState({ events: [], activityByEmployee: {}, sessionStatusByEmployee: {}, lastSeq: null, connected: false, stale: false });
});

describe('events store', () => {
  it('applies activity.changed to activityByEmployee', () => {
    useEvents.getState().apply(ev(1, 'activity.changed', { activity: 'coding' }));
    expect(useEvents.getState().activityByEmployee).toEqual({ emp_1: 'coding' });
    useEvents.getState().apply(ev(2, 'activity.changed', { activity: 'testing' }));
    expect(useEvents.getState().activityByEmployee.emp_1).toBe('testing');
    expect(useEvents.getState().lastSeq).toBe(2);
  });

  it('tracks session status and ignores events it already has', () => {
    const { apply } = useEvents.getState();
    apply(ev(1, 'session.status', { status: 'running' }));
    apply(ev(1, 'session.status', { status: 'failed' }));
    expect(useEvents.getState().sessionStatusByEmployee.emp_1).toBe('running');
    expect(useEvents.getState().events).toHaveLength(1);
  });

  it('forgets live state and marks it stale when the socket drops, until it reconnects', () => {
    const st = () => useEvents.getState();
    st().setConnected(true, 0);
    st().apply(ev(1, 'session.status', { status: 'running' }));
    st().apply(ev(2, 'activity.changed', { activity: 'coding' }));
    st().setConnected(false);
    expect(st().stale).toBe(true);
    expect(st().sessionStatusByEmployee).toEqual({});
    expect(st().activityByEmployee).toEqual({});
    expect(st().lastSeq).toBe(2);
    st().setConnected(true, 2);
    expect(st().stale).toBe(false);
  });

  it('keeps at most EVENT_BUFFER events, newest last', () => {
    const { apply } = useEvents.getState();
    for (let i = 1; i <= EVENT_BUFFER + 5; i++) apply(ev(i, 'system.notice', {}));
    const { events } = useEvents.getState();
    expect(events).toHaveLength(EVENT_BUFFER);
    expect(events.at(-1)!.seq).toBe(EVENT_BUFFER + 5);
  });
});

class FakeSocket {
  static all: FakeSocket[] = [];
  onmessage: ((m: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(public url: string) { FakeSocket.all.push(this); }
  close() { this.onclose?.(); }
  receive(o: unknown) { this.onmessage?.({ data: JSON.stringify(o) }); }
}

describe('event socket', () => {
  it('feeds the store and reconnects with since=lastSeq after a drop', () => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', FakeSocket);
    FakeSocket.all = [];
    const onReconnect = vi.fn();
    const stop = connectEvents(undefined, onReconnect);
    const first = FakeSocket.all[0]!;
    expect(first.url).toMatch(/\/ws\?token=/);
    expect(first.url).not.toMatch(/since=/);
    first.receive({ type: 'hello', seq: 10 });
    expect(onReconnect).toHaveBeenCalledTimes(1); // P8: the first hello also asks for a fresh read of every list
    expect(useEvents.getState().connected).toBe(true);
    first.receive(ev(11, 'activity.changed', { activity: 'reading' }));
    expect(useEvents.getState().activityByEmployee.emp_1).toBe('reading');

    first.onclose!();
    expect(useEvents.getState().connected).toBe(false);
    vi.advanceTimersByTime(600);
    expect(FakeSocket.all).toHaveLength(2);
    expect(FakeSocket.all[1]!.url).toMatch(/since=11/);
    expect(onReconnect).toHaveBeenCalledTimes(1);
    FakeSocket.all[1]!.receive({ type: 'hello', seq: 11 });
    expect(onReconnect).toHaveBeenCalledTimes(2);
    stop();
    vi.advanceTimersByTime(20_000);
    expect(FakeSocket.all).toHaveLength(2);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('ignores malformed frames with a warning and keeps going', () => {
    vi.stubGlobal('WebSocket', FakeSocket);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    FakeSocket.all = [];
    const stop = connectEvents();
    const s = FakeSocket.all[0]!;
    s.receive({ type: 'hello', seq: 0 });
    expect(() => s.onmessage!({ data: '{not json' })).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(1);
    s.receive(ev(1, 'activity.changed', { activity: 'testing' }));
    expect(useEvents.getState().activityByEmployee.emp_1).toBe('testing');
    stop();
    warn.mockRestore();
    vi.unstubAllGlobals();
  });
});
