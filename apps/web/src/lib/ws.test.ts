import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectEvents } from './ws';
import { useEvents } from './store';

/** A socket the test drives by hand. */
class FakeSocket {
  static all: FakeSocket[] = [];
  readyState = 0;
  onmessage: ((m: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onopen: (() => void) | null = null;
  constructor(public url: string) { FakeSocket.all.push(this); }
  send() {}
  close() { this.onclose?.(); }
  say(data: unknown) { this.onmessage?.({ data: JSON.stringify(data) }); }
}

beforeEach(() => {
  FakeSocket.all = [];
  vi.stubGlobal('WebSocket', FakeSocket);
  useEvents.setState({ events: [], lastSeq: null, connected: false, stale: false });
});
afterEach(() => vi.unstubAllGlobals());

describe('P8: the first connection catches up too', () => {
  it('asks callers to refetch on the FIRST hello, because events sent before the socket opened are never replayed', () => {
    const onReconnect = vi.fn();
    const stop = connectEvents(undefined, onReconnect);
    // a hire happened after the page loaded its employee list but before the socket opened: its event is gone
    FakeSocket.all[0]!.say({ type: 'hello', seq: 12 });
    expect(onReconnect).toHaveBeenCalledTimes(1);
    stop();
  });

  it('and again after every drop', () => {
    vi.useFakeTimers();
    const onReconnect = vi.fn();
    const stop = connectEvents(undefined, onReconnect);
    FakeSocket.all[0]!.say({ type: 'hello', seq: 1 });
    FakeSocket.all[0]!.onclose?.();
    vi.advanceTimersByTime(600);
    FakeSocket.all[1]!.say({ type: 'hello', seq: 5 });
    expect(onReconnect).toHaveBeenCalledTimes(2);
    stop();
    vi.useRealTimers();
  });
});
