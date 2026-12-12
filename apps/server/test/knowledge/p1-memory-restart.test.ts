import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { closeContext, openContext, type AppContext } from '../../src/context';
import { buildSystemPrompt } from '../../src/orchestrator/prompt';
import { createDepartment, createEmployee, getEmployee } from '../../src/org/repo';
import { MockAdapter } from '../../src/runtime/mock/mock';
import { updateSettings } from '../../src/settings';
import { TEST_PORT } from '../helpers/testApp';

/**
 * P1 item 20: memory survives a restart. Ada saves a private memory and publishes a department decision with her
 * tools; the server closes; a new server opens the same data folder. Ada finds both, a department colleague sees
 * only the decision, someone in another department sees neither, and both reach Ada's next prompt.
 */
const dirs: string[] = [];
const open: AppContext[] = [];
afterEach(async () => {
  for (const c of open.splice(0)) await closeContext(c).catch(() => {});
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function boot(dir: string, before?: (m: MockAdapter) => void) {
  const mock = new MockAdapter();
  before?.(mock);
  const ctx = await openContext({ host: '127.0.0.1', port: TEST_PORT, dataDir: dir, allowRemote: false }, { adapters: [mock] });
  open.push(ctx);
  return { ctx, mock };
}
const ask = (ctx: AppContext, to: string, body: string) => ctx.messaging.send({ senderId: 'ceo', recipientId: to, type: 'chat', body });
const results = (ctx: AppContext, empId: string, tool: string) =>
  (ctx.db.raw.prepare("SELECT result FROM tool_ops WHERE employee_id = ? AND name = ? AND status = 'done' ORDER BY rowid").all(empId, tool) as { result: string }[])
    .map((r) => r.result);

describe('P1 item 20: memory across restarts', () => {
  it('private memory and department decisions written before a restart are found, scoped, after it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'simployees-p1-mem-'));
    dirs.push(dir);
    const a = await boot(dir);
    updateSettings(a.ctx.db, { defaultProvider: 'mock' });
    const ops = createDepartment(a.ctx.db, { name: 'Ops' });
    const sales = createDepartment(a.ctx.db, { name: 'Sales' });
    const hire = (name: string, departmentId: string) => createEmployee(a.ctx.db, {
      name, role: 'r', provider: 'mock', autonomy: 'autonomous', departmentId, permissionProfile: 'custom',
      permissions: { safe: 'allow', message: 'allow', write: 'allow', exec: 'allow' },
    } as never);
    const ada = hire('Ada', ops.id), ben = hire('Ben', ops.id), cy = hire('Cy', sales.id);
    a.mock.script(ada.id, [
      { tool: 'remember', args: { title: 'Walrus invoices', body: 'Walrus Ltd pays only by bank transfer, never by card.' } },
      { tool: 'publish_decision', args: { scope: 'department', body: 'Walrus refunds need the Ops lead to sign off.' } },
      { text: 'Saved.' },
    ]);
    ask(a.ctx, ada.id, 'Remember how Walrus pays, and decide who signs off their refunds.');
    await a.ctx.orchestrator.onIdle();
    expect(results(a.ctx, ada.id, 'remember')).toHaveLength(1);
    expect(results(a.ctx, ada.id, 'publish_decision')).toHaveLength(1);
    await closeContext(a.ctx);
    open.splice(open.indexOf(a.ctx), 1);

    const b = await boot(dir, (m) => {
      m.script(ada.id, [{ tool: 'query_knowledge', args: { query: 'Walrus' } }, { text: 'Found it.' }]);
      m.script(ben.id, [{ tool: 'query_knowledge', args: { query: 'Walrus' } }, { text: 'Looked.' }]);
      m.script(cy.id, [{ tool: 'query_knowledge', args: { query: 'Walrus' } }, { text: 'Looked.' }]);
    });
    for (const e of [ada, ben, cy]) ask(b.ctx, e.id, 'What do we know about Walrus?');
    await b.ctx.orchestrator.onIdle();
    const [adaSees] = results(b.ctx, ada.id, 'query_knowledge');
    const [benSees] = results(b.ctx, ben.id, 'query_knowledge');
    const [cySees] = results(b.ctx, cy.id, 'query_knowledge');
    expect(adaSees).toMatch(/Walrus invoices/);
    expect(adaSees).toMatch(/Ops lead to sign off/);
    expect(benSees).toMatch(/Ops lead to sign off/);
    expect(benSees).not.toMatch(/bank transfer/);
    expect(cySees).not.toMatch(/bank transfer|Ops lead to sign off/);
    const prompt = buildSystemPrompt(b.ctx, getEmployee(b.ctx.db, ada.id)!, { input: 'A Walrus refund came in.', refType: null, refId: null } as never);
    expect(prompt).toMatch(/bank transfer/);
    expect(prompt).toMatch(/Ops lead to sign off/);
  });
});
