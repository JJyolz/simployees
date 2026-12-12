import { afterEach, describe, expect, it } from 'vitest';
import type { Settings } from '@simployees/shared';
import { HIRE_KEY, proposeHire } from '../../src/org/hireWithAi';
import type { ProviderHealth, RuntimeAdapter, TurnResult } from '../../src/runtime/types';
import { makeTestApp } from '../helpers/testApp';

let t: Awaited<ReturnType<typeof makeTestApp>>;
afterEach(async () => { await t?.close(); t = undefined as any; });

const proposal = (o: Record<string, unknown> = {}) => JSON.stringify({
  name: 'Priya', title: 'QA Engineer', role: 'Tests the web app and reports bugs', department: 'Quality',
  instructions: 'Write clear bug reports.', permissionProfile: 'standard', autonomy: 'assisted', skills: ['Bug reports', 'Unknown skill'], ...o,
});
const counts = () => {
  const n = (sql: string) => (t.ctx.db.raw.prepare(sql).get() as { n: number }).n;
  return {
    employees: n('SELECT COUNT(*) n FROM employees'), departments: n('SELECT COUNT(*) n FROM departments'),
    audit: n('SELECT COUNT(*) n FROM audit_log'), sessions: n('SELECT COUNT(*) n FROM sessions'), activations: n('SELECT COUNT(*) n FROM activations'),
  };
};

describe('proposeHire', () => {
  it('returns a validated proposal, matches library skills, and creates nothing', async () => {
    t = await makeTestApp();
    await t.inject('POST', '/api/skills', { name: 'Bug reports', instructions: 'How to write a bug report.' });
    t.mock.script(HIRE_KEY, [{ text: proposal() }]);
    const before = counts();
    const r = await t.inject('POST', '/api/hire/propose', { description: 'Someone to test our web app' });
    expect(r.statusCode).toBe(200);
    const p = r.json();
    expect(p).toMatchObject({ name: 'Priya', permissionProfile: 'standard', autonomy: 'assisted', escalated: false, reasons: [], department: 'Quality', departmentId: null });
    expect(p.matchedSkills.map((s: any) => s.name)).toEqual(['Bug reports']);
    expect(p.unknownSkills).toEqual(['Unknown skill']);
    expect(counts()).toEqual(before);
  });

  it('builder or autonomous is escalated; custom is downgraded to standard with a reason', async () => {
    t = await makeTestApp();
    t.mock.script(HIRE_KEY, [{ text: proposal({ permissionProfile: 'builder' }) }]);
    const b = await proposeHire(t.ctx, 'a builder');
    expect(b.escalated).toBe(true);
    expect(b.reasons.join(' ')).toMatch(/builder/i);

    t.mock.script(HIRE_KEY, [{ text: proposal({ autonomy: 'autonomous' }) }]);
    expect((await proposeHire(t.ctx, 'x')).escalated).toBe(true);

    t.mock.script(HIRE_KEY, [{ text: `Here you go:\n\`\`\`json\n${proposal({ permissionProfile: 'custom' })}\n\`\`\`` }]);
    const c = await proposeHire(t.ctx, 'x');
    expect(c.permissionProfile).toBe('standard');
    expect(c.escalated).toBe(true);
    expect(c.reasons.join(' ')).toMatch(/custom.*Studio/i);
  });

  it('sends the proposal schema, no tools, and the description as input', async () => {
    t = await makeTestApp();
    let seen: any;
    const orig = t.mock.runTurn.bind(t.mock);
    t.mock.runTurn = async (req, sink, signal) => { seen = req; return orig(req, sink, signal); };
    t.mock.script(HIRE_KEY, [{ text: proposal() }]);
    await proposeHire(t.ctx, 'Someone careful');
    expect(seen.tools).toEqual([]);
    expect(seen.responseSchema?.required).toContain('permissionProfile');
    expect(seen.input).toContain('Someone careful');
  });

  it('503 provider_unavailable with the probe detail when the default provider is down', async () => {
    const down: RuntimeAdapter = {
      id: 'ollama', label: 'Ollama', capabilities: { resume: false, interrupt: true, usage: 'measured' },
      probe: async (_s: Settings): Promise<ProviderHealth> => ({ available: false, detail: 'Ollama not reachable at http://127.0.0.1:11434' }),
      runTurn: async (): Promise<TurnResult> => { throw new Error('must not run'); },
    };
    t = await makeTestApp({ adapters: [down], settings: { defaultProvider: 'ollama' } });
    const before = counts();
    const r = await t.inject('POST', '/api/hire/propose', { description: 'anyone' });
    expect(r.statusCode).toBe(503);
    expect(r.json().error).toMatchObject({ code: 'provider_unavailable' });
    expect(r.json().error.message).toMatch(/not reachable/);
    expect(counts()).toEqual(before);
  });

  it('an adapter that throws is a 503 provider_unavailable, not a 500', async () => {
    t = await makeTestApp();
    t.mock.runTurn = async () => { throw new Error('socket hang up'); };
    const r = await t.inject('POST', '/api/hire/propose', { description: 'x' });
    expect(r.statusCode).toBe(503);
    expect(r.json().error).toMatchObject({ code: 'provider_unavailable' });
    expect(r.json().error.message).toMatch(/socket hang up/);
  });

  it('a reply that is not a valid proposal is a 502 and creates nothing', async () => {
    t = await makeTestApp();
    t.mock.script(HIRE_KEY, [{ text: 'I think you should hire a tester.' }]);
    const r = await t.inject('POST', '/api/hire/propose', { description: 'x' });
    expect(r.statusCode).toBe(502);
    expect(r.json().error.code).toBe('invalid_proposal');
    expect((await t.inject('GET', '/api/employees')).json()).toEqual([]);
  });

  it('hiring with the proposal goes through the normal hire path', async () => {
    t = await makeTestApp();
    const skill = (await t.inject('POST', '/api/skills', { name: 'Bug reports', instructions: 'x' })).json();
    const r = await t.inject('POST', '/api/employees', {
      name: 'Priya', role: 'Tests the app', provider: 'mock', title: 'QA Engineer', instructions: 'Be clear.',
      permissionProfile: 'builder', autonomy: 'autonomous', departmentName: 'Quality', skillIds: [skill.id], confirmEscalation: true,
    });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ title: 'QA Engineer', permissionProfile: 'builder', autonomy: 'autonomous', departmentName: 'Quality' });
    const view = (await t.inject('GET', `/api/employees/${r.json().id}/skills`)).json();
    expect(view.own.map((s: any) => s.name)).toEqual(['Bug reports']);
    const audit = t.ctx.db.raw.prepare("SELECT detail FROM audit_log WHERE action = 'employee.hire'").get() as { detail: string };
    expect(JSON.parse(audit.detail)).toMatchObject({ permissionProfile: 'builder', autonomy: 'autonomous' });
    // custom is never accepted at hire time
    expect((await t.inject('POST', '/api/employees', { name: 'X', role: 'r', provider: 'mock', permissionProfile: 'custom' })).statusCode).toBe(400);
  });
});
