import { describe, expect, it } from 'vitest';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { refresh } from './refresh';

/** A server whose employee list changes while the first request is still on its way back. */
function setup() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 5_000 } } });
  let served = 0;
  const releases: (() => void)[] = [];
  const server = { list: ['Ada'] };
  const queryFn = () => {
    const snapshot = [...server.list]; // what this request saw when the server handled it
    served++;
    return new Promise<string[]>((resolve) => { releases.push(() => resolve(snapshot)); });
  };
  const observer = new QueryObserver(qc, { queryKey: ['employees'], queryFn });
  const unsubscribe = observer.subscribe(() => {});
  return { qc, server, served: () => served, releases, unsubscribe };
}

describe('P8: a change that arrives while the first fetch is in flight', () => {
  it('plain invalidateQueries is swallowed (the bug)', async () => {
    const t = setup();
    await Promise.resolve();
    expect(t.served()).toBe(1);
    t.server.list.push('Talia');           // the hire
    void t.qc.invalidateQueries({ queryKey: ['employees'] }); // the event
    await Promise.resolve();
    t.releases[0]!();                      // the first request now answers, with the old list
    await new Promise((r) => setTimeout(r, 10));
    expect(t.qc.getQueryData(['employees'])).toEqual(['Ada']); // stale, and nothing will ask again for 5 s
    expect(t.served()).toBe(1);
    t.unsubscribe();
  });

  it('refresh() reads the list again after the change', async () => {
    const t = setup();
    await Promise.resolve();
    t.server.list.push('Talia');
    refresh(t.qc, ['employees']);
    await new Promise((r) => setTimeout(r, 10));
    expect(t.served()).toBe(2);
    t.releases[0]?.(); // the dropped request may still answer; it is ignored
    t.releases[1]!();
    await new Promise((r) => setTimeout(r, 10));
    expect(t.qc.getQueryData(['employees'])).toEqual(['Ada', 'Talia']);
    t.unsubscribe();
  });
});
