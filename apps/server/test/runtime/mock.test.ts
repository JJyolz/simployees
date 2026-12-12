import { describe, expect, it } from 'vitest';
import { MockAdapter, type MockStep } from '../../src/runtime/mock/mock';
import { AdapterRegistry } from '../../src/runtime/registry';
import { runAdapterContract, type Scenario } from './contract';

function stepsFor(s: Scenario): MockStep[] {
  switch (s.kind) {
    case 'text': return [{ text: s.text }];
    case 'tool_then_text': return [{ tool: s.tool, args: s.args }, { text: s.text }];
    case 'endless_tools': return Array.from({ length: 50 }, () => ({ tool: s.tool, args: s.args }));
    case 'slow': return [{ delayMs: 60_000 }];
    case 'error': return [{ error: s.error }];
  }
}

runAdapterContract('mock', (scenario) => {
  const m = new MockAdapter();
  m.script('*', stepsFor(scenario));
  return m;
});

const base = { sessionId: 's', model: 'mock', system: 'sys', history: [], input: 'abcdefgh', tools: [], cwd: '.', maxSteps: 5 };
const sink = { text() {}, toolCall() {}, executeTool: async () => ({ ok: true, content: '' }), toolResult() {} };
const sig = () => new AbortController().signal;

describe('MockAdapter specifics', () => {
  it('empty script yields "ok" and estimated usage', async () => {
    const r = await new MockAdapter().runTurn(base, sink, sig());
    expect(r.finalText).toBe('ok');
    expect(r.usage).toMatchObject({ kind: 'estimated', inputTokens: Math.ceil(('sys'.length + 'abcdefgh'.length) / 4) });
  });
  it('scripts are keyed by employee, consumed per turn, falling back to *', async () => {
    const m = new MockAdapter();
    m.script('emp_a', [{ text: 'A1' }]);
    m.script('*', [{ text: 'STAR' }]);
    expect((await m.runTurn({ ...base, employeeId: 'emp_a' }, sink, sig())).finalText).toBe('A1');
    expect((await m.runTurn({ ...base, employeeId: 'emp_a' }, sink, sig())).finalText).toBe('STAR');
    expect((await m.runTurn({ ...base, employeeId: 'emp_a' }, sink, sig())).finalText).toBe('ok');
  });
});

describe('AdapterRegistry', () => {
  it('gets, lists, throws on unknown, caches health for 10 s', async () => {
    const r = new AdapterRegistry();
    let probes = 0;
    const m = new MockAdapter();
    const orig = m.probe.bind(m);
    m.probe = async (c) => { probes++; return orig(c); };
    r.register(m);
    expect(r.get('mock')).toBe(m);
    expect(r.list()).toEqual([m]);
    expect(() => r.get('ollama')).toThrow(/ollama/);
    const settings = {} as never;
    await r.health(settings); await r.health(settings);
    expect(probes).toBe(1);
  });
  it('a throwing probe reports unavailable', async () => {
    const r = new AdapterRegistry();
    const m = new MockAdapter();
    m.probe = async () => { throw new Error('nope'); };
    r.register(m);
    expect((await r.health({} as never)).mock).toEqual({ available: false, detail: 'nope' });
  });
});
