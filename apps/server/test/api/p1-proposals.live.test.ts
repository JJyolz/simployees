import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { createEmployee } from '../../src/org/repo';
import { OllamaAdapter } from '../../src/runtime/ollama/ollama';
import { fast, type T } from '../tools/setup';
import { cleanupRepos, makeRepo } from '../git/helpers';

/**
 * P1 items 11–14, LIVE: the Chief of Staff's proposal written by the installed LOCAL model (SIMPLOYEES_LIVE_OLLAMA=1).
 * Pass means: the model's own answer (not the fallback) passes every server check for a two-project objective.
 */
const live = process.env.SIMPLOYEES_LIVE_OLLAMA === '1';
const MODEL = process.env.SIMPLOYEES_LIVE_MODEL ?? 'qwen2.5:7b';
let t: T;
afterEach(async () => { await t?.close(); t = undefined as any; });
afterAll(cleanupRepos);

describe.skipIf(!live)(`LIVE Chief of Staff (${MODEL})`, () => {
  it('turns a CEO objective into a valid two-project proposal', async () => {
    t = await fast({ defaultProvider: 'ollama', defaultModel: MODEL, ollamaUrl: 'http://127.0.0.1:11434' });
    t.ctx.adapters.register(new OllamaAdapter(() => 'http://127.0.0.1:11434'));
    const eng = t.ctx.org.createDepartment({ name: 'Engineering' });
    const docs = t.ctx.org.createDepartment({ name: 'Docs' });
    const hire = (name: string, role: string, departmentId: string, managerId?: string) =>
      createEmployee(t.ctx.db, { name, role, title: role, provider: 'ollama', model: MODEL, departmentId, autonomy: 'manual', ...(managerId ? { managerId } : {}) } as never);
    hire('Cora', 'Chief of Staff', eng.id);
    const mia = hire('Mia', 'Engineering manager', eng.id), ivan = hire('Ivan', 'Software engineer', eng.id, mia.id), vera = hire('Vera', 'QA engineer', eng.id, mia.id);
    const dan = hire('Dan', 'Docs lead', docs.id), wes = hire('Wes', 'Technical writer', docs.id, dan.id);
    const pa = t.ctx.projects.create({ name: 'CSV export', kind: 'code', members: [mia, ivan, vera].map((e) => ({ employeeId: e.id, role: 'member' })) });
    await t.ctx.git.connect(pa.id, makeRepo());
    t.ctx.projects.create({ name: 'User guide', members: [dan, wes].map((e) => ({ employeeId: e.id, role: 'member' })) });
    const started = Date.now();
    const r = await t.inject('POST', '/api/objectives/propose', { objective: 'Ship a CSV export function (toCsv with correct quoting) and a short user guide that explains how to use it.' });
    const p = r.json();
    console.log('LIVE proposal:', JSON.stringify({ summary: p.proposal?.summary, ms: Date.now() - started, status: r.statusCode, source: p.source, errors: p.errors, warnings: p.warnings, projects: p.proposal?.projects?.map((x: any) => ({ projectId: x.projectId, managerId: x.managerId, reviewerId: x.reviewerId, steps: x.steps.map((s: any) => `${s.key}:${s.ownerId}<-${(s.dependsOn ?? []).join('+')}`) })), gaps: p.proposal?.staffingGaps }));
    expect(r.statusCode).toBe(201);
    expect(p.source).toBe('model');
    expect(p.errors).toEqual([]);
    expect(p.proposal.projects).toHaveLength(2);
    // dispatched once by the CEO, twice at the same moment: one run per project, nothing else started
    const [d1, d2] = await Promise.all([1, 2].map(() => t.inject('POST', `/api/objectives/proposals/${p.id}/dispatch`, {})));
    console.log('LIVE dispatch:', JSON.stringify({ s1: d1!.statusCode, s2: d2!.statusCode, runs: d1!.json().runs }));
    expect(d1!.json().runs).toEqual(d2!.json().runs);
    expect(d1!.json().runs).toHaveLength(2);
    expect((t.ctx.db.raw.prepare('SELECT COUNT(*) AS n FROM workflow_runs').get() as { n: number }).n).toBe(2);
    await t.inject('POST', '/api/stop-all', {}); // the dispatched work itself is not part of this check
  }, 300_000);
});
