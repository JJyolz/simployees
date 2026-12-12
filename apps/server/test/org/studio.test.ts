import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createKnowledge } from '../../src/knowledge/repo';
import { buildSystemPrompt } from '../../src/orchestrator/prompt';
import { updateEmployee } from '../../src/org/repo';
import { workspaceRootFor } from '../../src/tools/workspace/jail';
import { fast, toolKit, type T } from '../tools/setup';

let t: T;
afterEach(async () => { await t?.close(); t = undefined as any; });

const names = (specs: { name: string }[]) => specs.map((s) => s.name);

describe('Advanced Agent Studio fields', () => {
  it('toolsDisabled removes tools from toolsFor and refuses calls to them', async () => {
    t = await fast();
    const k = toolKit(t);
    const a = k.hire('Ada');
    const session = t.ctx.orchestrator.startSession(a.id);
    expect(names(t.ctx.orchestrator.toolHost.toolsFor(a, session))).toContain('query_knowledge');
    const r = await t.inject('PATCH', `/api/employees/${a.id}`, { toolsDisabled: ['query_knowledge', 'send_message'] });
    expect(r.statusCode).toBe(200);
    expect(r.json().toolsDisabled).toEqual(['query_knowledge', 'send_message']);
    const after = names(t.ctx.orchestrator.toolHost.toolsFor(a, session));
    expect(after).not.toContain('query_knowledge');
    expect(after).not.toContain('send_message');
    expect(after).toContain('list_dir');
    const out = await k.call(a, 'query_knowledge', { query: 'x' });
    expect(out.ok).toBe(false);
    expect(out.content).toMatch(/disabled/i);
    expect((await t.inject('PATCH', `/api/employees/${a.id}`, { toolsDisabled: ['no_such_tool'] })).statusCode).toBe(400);
  });

  it('memoryEnabled false disables remember and keeps private memory out of the prompt', async () => {
    t = await fast();
    const k = toolKit(t);
    const a = k.hire('Ada');
    createKnowledge(t.ctx.db, { scope: 'employee', scopeId: a.id, kind: 'memory', title: 'Pelican note', body: 'pelican habit', createdBy: a.id });
    const act = { input: 'pelican', refType: null, refId: null } as any;
    expect(buildSystemPrompt(t.ctx, a, act)).toContain('Pelican note');
    const off = (await t.inject('PATCH', `/api/employees/${a.id}`, { memoryEnabled: false })).json();
    expect(off.memoryEnabled).toBe(false);
    const session = t.ctx.orchestrator.startSession(a.id);
    expect(names(t.ctx.orchestrator.toolHost.toolsFor(off, session))).not.toContain('remember');
    expect((await k.call(off, 'remember', { title: 'x', body: 'y' })).ok).toBe(false);
    expect(buildSystemPrompt(t.ctx, off, act)).not.toContain('Pelican note');
    expect((await k.call(off, 'query_knowledge', { query: 'pelican' })).content).toMatch(/Nothing found/);
  });

  it('working directory must be inside the data dir workspaces; outside is a 400', async () => {
    t = await fast();
    const a = toolKit(t).hire('Ada');
    const inside = join(t.ctx.dataDir, 'workspaces', 'shared-site');
    const ok = await t.inject('PATCH', `/api/employees/${a.id}`, { workingDir: inside });
    expect(ok.statusCode).toBe(200);
    expect(workspaceRootFor(t.ctx, ok.json())).toBe(inside);
    for (const bad of ['C:\\Windows', join(t.ctx.dataDir, '..'), t.ctx.dataDir, join(t.ctx.dataDir, 'workspaces', '..', 'live.db'), 'relative\\dir', '\\\\server\\share']) {
      expect((await t.inject('PATCH', `/api/employees/${a.id}`, { workingDir: bad })).statusCode, bad).toBe(400);
    }
    expect((await t.inject('PATCH', `/api/employees/${a.id}`, { workingDir: null })).json().workingDir).toBeNull();
    // a stored value that is no longer allowed falls back to the default workspace
    const e = updateEmployee(t.ctx.db, a.id, { workingDir: 'C:\\Windows' });
    expect(workspaceRootFor(t.ctx, e)).toBe(join(t.ctx.dataDir, 'workspaces', a.id));
  });

  it('import and export never carry a working directory', async () => {
    t = await fast();
    const a = toolKit(t).hire('Ada');
    await t.inject('PATCH', `/api/employees/${a.id}`, { workingDir: join(t.ctx.dataDir, 'workspaces', 'x') });
    const exported = (await t.inject('GET', `/api/employees/${a.id}/export`)).json();
    expect(exported.workingDir).toBeUndefined();
    expect((await t.inject('POST', '/api/employees/import', { employee: { ...exported, workingDir: 'C:\\Windows' } })).statusCode).toBe(400);
  });

  it('previews effective permissions for a draft without saving', async () => {
    t = await fast();
    const r = await t.inject('POST', '/api/permissions/preview', { permissionProfile: 'custom', autonomy: 'autonomous', permissions: { write: 'allow', exec: 'ask', network: 'deny', safe: 'allow', message: 'allow' } });
    expect(r.json().decisions).toEqual({ safe: 'allow', message: 'allow', write: 'allow', exec: 'ask', network: 'deny' });
    expect(r.json().escalations.length).toBe(2);
    expect((await t.inject('GET', '/api/tools')).json().map((x: any) => x.name)).toContain('remember');
  });

  it('duplicate copies skill and MCP assignments', async () => {
    t = await fast();
    const a = toolKit(t).hire('Ada');
    const s = (await t.inject('POST', '/api/skills', { name: 'S', instructions: 'x' })).json();
    const m = (await t.inject('POST', '/api/mcp', { name: 'M', transport: 'http', url: 'https://x.example/mcp' })).json();
    await t.inject('PATCH', `/api/employees/${a.id}/skills`, { skillIds: [s.id] });
    await t.inject('PATCH', `/api/employees/${a.id}/mcp`, { mcpIds: [m.id], confirmEscalation: true });
    const copy = (await t.inject('POST', `/api/employees/${a.id}/duplicate`, { confirmEscalation: true })).json();
    expect((await t.inject('GET', `/api/employees/${copy.id}/skills`)).json().own.map((x: any) => x.id)).toEqual([s.id]);
    expect((await t.inject('GET', `/api/employees/${copy.id}/mcp`)).json().map((x: any) => x.id)).toEqual([m.id]);
  });

  it('a hard delete removes skill and MCP assignments too', async () => {
    t = await fast();
    const a = toolKit(t).hire('Ada');
    const s = (await t.inject('POST', '/api/skills', { name: 'S', instructions: 'x' })).json();
    const m = (await t.inject('POST', '/api/mcp', { name: 'M', transport: 'http', url: 'https://x.example/mcp' })).json();
    await t.inject('PATCH', `/api/employees/${a.id}/skills`, { skillIds: [s.id] });
    await t.inject('PATCH', `/api/employees/${a.id}/mcp`, { mcpIds: [m.id], confirmEscalation: true });
    const rows = (table: string) => (t.ctx.db.raw.prepare(`SELECT COUNT(*) n FROM ${table} WHERE employee_id = ?`).get(a.id) as { n: number }).n;
    expect([rows('employee_skills'), rows('employee_mcp')]).toEqual([1, 1]);
    expect((await t.inject('DELETE', `/api/employees/${a.id}?hard=1`)).statusCode).toBe(204);
    expect([rows('employee_skills'), rows('employee_mcp')]).toEqual([0, 0]);
    // the library entries themselves stay
    expect((await t.inject('GET', '/api/skills')).json()).toHaveLength(1);
    expect((await t.inject('GET', '/api/mcp')).json()).toHaveLength(1);
  });
});
