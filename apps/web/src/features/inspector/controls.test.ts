import { describe, expect, it } from 'vitest';
import type { SessionStatus } from '@simployees/shared';
import { planControls, type ControlId } from './controls';

const caps = { resume: true, interrupt: true, usage: 'measured' as const };
const plan = (o: { status?: SessionStatus; caps?: typeof caps | undefined; employee?: 'active' | 'paused' | 'archived'; stale?: boolean; queued?: number }) =>
  planControls({ employeeStatus: o.employee ?? 'active', sessionStatus: o.status, caps: 'caps' in o ? o.caps : caps, runtime: 'Ollama', queued: o.queued ?? 0, stale: o.stale ?? false });
const shown = (o: Parameters<typeof plan>[0]): ControlId[] => plan(o).shown;
const hidden = (o: Parameters<typeof plan>[0]) => plan(o).hidden.map((h) => h.id);

describe('planControls', () => {
  it('a running session can be stopped and restarted, not started or resumed', () => {
    expect(shown({ status: 'running' })).toEqual(expect.arrayContaining(['stop', 'restart', 'pause']));
    expect(hidden({ status: 'running' })).toEqual(expect.arrayContaining(['start', 'resume_session', 'resume_work']));
  });
  it('an idle session has nothing to stop', () => {
    expect(shown({ status: 'idle' })).not.toContain('stop');
    expect(plan({ status: 'idle' }).hidden.find((h) => h.id === 'stop')?.reason).toMatch(/nothing is running/i);
  });
  it('queued work can be stopped even when the session is idle', () => {
    expect(shown({ status: 'idle', queued: 2 })).toContain('stop');
    expect(shown({ status: 'idle', queued: 0 })).not.toContain('stop');
  });
  it('no session yet: Start is offered, Restart is not', () => {
    expect(shown({})).toContain('start');
    expect(shown({})).not.toContain('restart');
  });
  it('a stopped session can be resumed only if the runtime can resume', () => {
    expect(shown({ status: 'stopped' })).toContain('resume_session');
    const no = plan({ status: 'stopped', caps: { ...caps, resume: false } });
    expect(no.shown).not.toContain('resume_session');
    expect(no.hidden.find((h) => h.id === 'resume_session')?.reason).toMatch(/cannot resume/i);
    expect(no.shown).toContain('restart');
  });
  it('Stop needs a runtime that can interrupt', () => {
    expect(shown({ status: 'running', caps: { ...caps, interrupt: false } })).not.toContain('stop');
  });
  it('unknown capabilities hide the capability controls and say why', () => {
    const p = plan({ status: 'stopped', caps: undefined });
    expect(p.shown).not.toContain('resume_session');
    expect(p.hidden.find((h) => h.id === 'resume_session')?.reason).toMatch(/not known/i);
  });
  it('Resume work only when paused, Pause only when active', () => {
    expect(shown({ employee: 'paused' })).toContain('resume_work');
    expect(shown({ employee: 'paused' })).not.toContain('pause');
    expect(shown({ employee: 'active' })).toContain('pause');
  });
  it('while the socket is down, session controls are hidden', () => {
    const p = plan({ status: 'running', stale: true });
    expect(p.shown).not.toContain('stop');
    expect(p.hidden.find((h) => h.id === 'stop')?.reason).toMatch(/reconnect/i);
  });
  it('an archived employee can only be edited or duplicated', () => {
    expect(shown({ employee: 'archived', status: 'stopped' }).sort()).toEqual(['duplicate', 'edit']);
  });
  it('every control is either shown or hidden with a reason', () => {
    const p = plan({ status: 'failed' });
    expect(p.shown.length + p.hidden.length).toBe(11);
    for (const h of p.hidden) expect(h.reason.length).toBeGreaterThan(5);
  });
});
