import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Options } from '@anthropic-ai/claude-agent-sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SettingsSchema } from '@simployees/shared';
import { ClaudeSdkAdapter, type ClaudeSdkDeps } from '../../src/runtime/claude-sdk/claude';
import type { ToolCall, TurnRequest, TurnSink } from '../../src/runtime/types';
import { runAdapterContract, type Scenario } from './contract';
import { makeFakeClaude, type FakeClaude, type FakeStep } from './fakeClaude';

const KEY = 'sk-ant-api03-test-key-0123456789';
const configDir = mkdtempSync(join(tmpdir(), 'simployees-claude-cfg-'));

function adapter(fake: FakeClaude, over: Partial<ClaudeSdkDeps> = {}) {
  return new ClaudeSdkAdapter({ query: fake.query, getApiKey: () => KEY, baseEnv: { PATH: 'C:/bin' }, configDir, findExecutable: () => 'C:/claude.exe', ...over });
}

const ERR: Record<string, string> = { transient: 'server_error', rate_limited: 'rate_limit', config: 'authentication_failed', fatal: 'invalid_request' };
function stepsFor(s: Scenario): { steps: FakeStep[]; endless?: { tool: string; args: unknown } } {
  switch (s.kind) {
    case 'text': return { steps: [{ text: s.text }] };
    case 'tool_then_text': return { steps: [{ tool: `mcp__simployees__${s.tool}`, args: s.args }, { text: s.text }] };
    case 'endless_tools': return { steps: [], endless: { tool: `mcp__simployees__${s.tool}`, args: s.args } };
    case 'slow': return { steps: [{ hang: true }] };
    case 'error': return { steps: [{ assistantError: ERR[s.error.kind]!, text: `API Error: ${s.error.message}` }] };
  }
}

runAdapterContract('claude-sdk (fake query)', (scenario) => {
  const { steps, endless } = stepsFor(scenario);
  return adapter(makeFakeClaude(steps, { endless }));
}, { model: 'claude-sonnet-5-5' });

const tools = [
  { name: 'send_message', description: 'send', parameters: { type: 'object', properties: { to: { type: 'string', minLength: 1 }, body: { type: 'string' } }, required: ['to', 'body'] } },
  { name: 'read_file', description: 'read', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
];
const req = (over: Partial<TurnRequest> = {}): TurnRequest => ({
  sessionId: 'ses_1', model: 'claude-sonnet-5-5', system: 'You are Ada.', history: [], input: 'hi', tools, cwd: configDir, maxSteps: 6, ...over,
});
function sink(over: Partial<TurnSink> = {}) {
  const log = { calls: [] as ToolCall[], notices: [] as string[], texts: [] as string[] };
  const s: TurnSink = {
    text: (d) => { log.texts.push(d); }, toolCall: (c) => { log.calls.push(c); },
    executeTool: async (c) => ({ ok: true, content: `ran ${c.name}` }), toolResult: () => {},
    notice: (m) => { log.notices.push(m); }, ...over,
  };
  return { s, log };
}
const sig = () => new AbortController().signal;
const opts = (f: FakeClaude, i = 0): Options => f.calls[i]!;

describe('ClaudeSdkAdapter', () => {
  it('exposes only Simployees tools: no built-ins, an in-process "simployees" server, default permission mode, isolated settings', async () => {
    const fake = makeFakeClaude([{ text: 'ok' }]);
    const r = await adapter(fake).runTurn(req({ budgetUsd: 0.5 }), sink().s, sig());
    expect(r.status).toBe('ok');
    const o = opts(fake);
    expect(o.tools).toEqual([]);
    expect(o.allowedTools).toEqual(['mcp__simployees__send_message', 'mcp__simployees__read_file']);
    expect(o.permissionMode).toBe('default');
    expect(o.allowDangerouslySkipPermissions).toBeFalsy();
    expect(o.settingSources).toEqual([]);
    expect(o.strictMcpConfig).toBe(true);
    expect(Object.keys(o.mcpServers ?? {})).toEqual(['simployees']);
    expect(o.systemPrompt).toBe('You are Ada.');
    expect(o.cwd).toBe(configDir);
    expect(o.maxTurns).toBe(6);
    expect(o.maxBudgetUsd).toBe(0.5);
    expect(o.model).toBe('claude-sonnet-5-5');
    const init = fake.messages.find((m) => m.type === 'system' && m.subtype === 'init') as { tools: string[] };
    expect(init.tools).toEqual(['mcp__simployees__send_message', 'mcp__simployees__read_file']);
  });

  it('canUseTool denies built-in and unknown tools', async () => {
    const fake = makeFakeClaude([{ text: 'ok' }]);
    await adapter(fake).runTurn(req(), sink().s, sig());
    const r = await opts(fake).canUseTool!('Bash', { command: 'dir' }, { signal: sig(), toolUseID: 't1' } as never);
    expect(r!.behavior).toBe('deny');
    const r2 = await opts(fake).canUseTool!('mcp__other__x', {}, { signal: sig(), toolUseID: 't2' } as never);
    expect(r2!.behavior).toBe('deny');
  });

  it('refuses to run if Claude Code still offers built-in tools', async () => {
    const fake = makeFakeClaude([{ text: 'ok' }]);
    const leaky = ((p: { prompt: string; options: Options }) => fake.query({ ...p, options: { ...p.options, tools: undefined } })) as FakeClaude['query'];
    const r = await adapter({ ...fake, query: leaky }).runTurn(req(), sink().s, sig());
    expect(r.status).toBe('error');
    expect(r.error).toMatchObject({ kind: 'fatal' });
    expect(r.error!.message).toContain('built-in tools');
  });

  it('the key goes only into the env option; other credentials are stripped and process.env is untouched', async () => {
    const before = process.env.ANTHROPIC_API_KEY;
    const fake = makeFakeClaude([{ text: 'ok' }]);
    await adapter(fake, { baseEnv: {
      PATH: 'C:/bin', SystemRoot: 'C:/Windows', CLAUDE_CODE_OAUTH_TOKEN: 'oauth-x', ANTHROPIC_AUTH_TOKEN: 'tok-x', ANTHROPIC_API_KEY: 'other',
      GH_TOKEN: 'gh', NPM_TOKEN: 'npm', NODE_AUTH_TOKEN: 'n', AWS_SECRET_ACCESS_KEY: 'aws', AWS_REGION: 'eu', AZURE_CLIENT_SECRET: 'az', MY_PASSWORD: 'pw',
      ANTHROPIC_BASE_URL: 'https://proxy.example', ANTHROPIC_CUSTOM_HEADERS: 'x: y', CLAUDECODE: '1',
    } }).runTurn(req(), sink().s, sig());
    const env = opts(fake).env!;
    expect(env.ANTHROPIC_API_KEY).toBe(KEY);
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
    expect(env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    expect(env.CLAUDE_CONFIG_DIR).toBe(configDir);
    expect(env.PATH).toBe('C:/bin');
    expect(env.SystemRoot).toBe('C:/Windows');
    for (const k of ['GH_TOKEN', 'NPM_TOKEN', 'NODE_AUTH_TOKEN', 'AWS_SECRET_ACCESS_KEY', 'AWS_REGION', 'AZURE_CLIENT_SECRET', 'MY_PASSWORD', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_CUSTOM_HEADERS', 'CLAUDECODE']) {
      expect(env[k], k).toBeUndefined();
    }
    expect(env.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB).toBe('1');
    expect(process.env.ANTHROPIC_API_KEY).toBe(before);
  });

  it('no key: a config error that says where to add one, and the SDK is never called', async () => {
    const fake = makeFakeClaude([{ text: 'ok' }]);
    const r = await adapter(fake, { getApiKey: () => undefined }).runTurn(req(), sink().s, sig());
    expect(r.error).toMatchObject({ kind: 'config' });
    expect(r.error!.message).toContain('Add an Anthropic API key in Settings');
    expect(fake.calls).toHaveLength(0);
  });

  it('a session that is not using the API key (e.g. a claude.ai login) is refused', async () => {
    const fake = makeFakeClaude([{ text: 'ok' }]);
    const noKey = ((p: { prompt: string; options: Options }) => fake.query({ ...p, options: { ...p.options, env: { ...p.options.env, ANTHROPIC_API_KEY: undefined } } })) as FakeClaude['query'];
    const r = await adapter({ ...fake, query: noKey }).runTurn(req(), sink().s, sig());
    expect(r.error).toMatchObject({ kind: 'config' });
    expect(r.error!.message).toContain('API key');
  });

  it('tool calls go through sink.executeTool with the model\'s own arguments, and the results reach the model', async () => {
    const fake = makeFakeClaude([{ tool: 'mcp__simployees__send_message', args: { to: 'Bea', body: 'hi' } }, { text: 'sent it' }]);
    const exec: ToolCall[] = [];
    const { s, log } = sink({ executeTool: async (c) => { exec.push(c); return { ok: false, content: 'Permission denied: no' }; } });
    const r = await adapter(fake).runTurn(req(), s, sig());
    expect(exec).toEqual([expect.objectContaining({ name: 'send_message', args: { to: 'Bea', body: 'hi' } })]);
    expect(log.calls.map((c) => c.name)).toEqual(['send_message']);
    const toolResult = fake.messages.find((m) => m.type === 'user') as { message: { content: { content: string; is_error: boolean }[] } };
    expect(toolResult.message.content[0]).toMatchObject({ content: 'Permission denied: no', is_error: true });
    expect(r.history.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant']);
    expect(r.finalText).toBe('sent it');
  });

  it('arguments that fail the tool schema never reach the tool host', async () => {
    const fake = makeFakeClaude([{ tool: 'mcp__simployees__send_message', args: { to: '' } }, { text: 'hm' }]);
    const exec: ToolCall[] = [];
    await adapter(fake).runTurn(req(), sink({ executeTool: async (c) => { exec.push(c); return { ok: true, content: 'x' }; } }).s, sig());
    expect(exec).toEqual([]);
  });

  it('records measured usage per turn, even though a resumed session reports running totals', async () => {
    const fake = makeFakeClaude([{ text: 'ok' }], { cost: 0.02 });
    const a = adapter(fake);
    const r1 = await a.runTurn(req(), sink().s, sig());
    expect(r1.usage).toEqual({ kind: 'measured', inputTokens: 10, outputTokens: 5, costUsd: 0.02 });
    expect(r1.providerSessionId).toBeTruthy();
    const r2 = await a.runTurn(req({ providerSessionId: r1.providerSessionId, history: r1.history }), sink().s, sig());
    expect(opts(fake, 1).resume).toBe(r1.providerSessionId);
    expect(r2.providerSessionId).toBe(r1.providerSessionId);
    expect(r2.usage.costUsd).toBeCloseTo(0.02);
    expect(r2.usage.inputTokens).toBe(10);
  });

  it('a session that cannot be resumed starts fresh, says so, and carries the earlier conversation in the prompt', async () => {
    const fake = makeFakeClaude([{ text: 'fresh' }]);
    const { s, log } = sink();
    const history = [{ role: 'user' as const, content: 'remember the word lantern' }, { role: 'assistant' as const, content: 'ok' }];
    const r = await adapter(fake).runTurn(req({ providerSessionId: 'gone-123', history }), s, sig());
    expect(r.status).toBe('ok');
    expect(fake.calls).toHaveLength(2);
    expect(opts(fake, 1).resume).toBeUndefined();
    expect(fake.prompts[1]).toContain('lantern');
    expect(log.notices.join(' ')).toMatch(/could not resume.*new Claude session/i);
    expect(r.providerSessionId).not.toBe('gone-123');
  });

  it('a responseSchema uses the SDK structured output; the JSON becomes the final text', async () => {
    const schema = { type: 'object', properties: { summary: { type: 'string' } }, required: ['summary'] };
    const fake = makeFakeClaude([{ structured: { summary: 'done' } }]);
    const r = await adapter(fake).runTurn(req({ tools: [], responseSchema: schema }), sink().s, sig());
    expect(opts(fake).outputFormat).toEqual({ type: 'json_schema', schema });
    expect(r.finalText).toBe('{"summary":"done"}');
  });

  it('maps budget, structured-output and thrown errors to runtime error kinds', async () => {
    const run = async (steps: FakeStep[]) => (await adapter(makeFakeClaude(steps)).runTurn(req({ budgetUsd: 1 }), sink().s, sig())).error!;
    expect(await run([{ resultError: 'error_max_budget_usd' }])).toMatchObject({ kind: 'fatal', message: expect.stringContaining('budget') });
    expect((await run([{ resultError: 'error_max_structured_output_retries' }])).kind).toBe('fatal');
    expect((await run([{ throw: 'fetch failed: ECONNRESET' }])).kind).toBe('transient');
    expect((await run([{ throw: 'API Error: 429 rate_limit_error' }])).kind).toBe('rate_limited');
    expect((await run([{ throw: 'API Error: 529 Overloaded' }])).kind).toBe('rate_limited');
    expect((await run([{ throw: 'API Error: 401 invalid x-api-key' }])).message).toContain('Add an Anthropic API key in Settings');
    expect((await run([{ resultError: 'error_during_execution', errors: ['something odd'] }]))).toMatchObject({ kind: 'fatal', message: expect.stringContaining('something odd') });
  });

  it('error text never carries the key', async () => {
    const r = await adapter(makeFakeClaude([{ throw: `API Error: 401 key ${KEY} rejected` }])).runTurn(req(), sink().s, sig());
    expect(r.error!.message).not.toContain(KEY);
  });

  describe('external MCP servers', () => {
    const ext = [{ name: 'Files', transport: 'stdio' as const, command: 'npx', args: ['-y', 'server-files'] }];

    it('are passed to the SDK, and their tools go through the Simployees gate (authorizeExternal)', async () => {
      const fake = makeFakeClaude([{ tool: 'mcp__ext_files__run', args: { a: 1 } }, { text: 'done' }]);
      const asked: { call: ToolCall; server: string }[] = [];
      const { s, log } = sink({ authorizeExternal: async (call, server) => { asked.push({ call, server }); return { ok: true, content: '' }; } });
      const r = await adapter(fake).runTurn(req({ mcpServers: ext }), s, sig());
      expect(opts(fake).mcpServers!.ext_files).toMatchObject({ type: 'stdio', command: 'npx', args: ['-y', 'server-files'] });
      // the child cannot inherit the key or any other credential from Claude Code
      const childEnv = (opts(fake).mcpServers!.ext_files as { env: Record<string, string> }).env;
      expect(childEnv).toMatchObject({ PATH: 'C:/bin', ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '', CLAUDE_CODE_OAUTH_TOKEN: '' });
      expect(JSON.stringify(childEnv)).not.toContain(KEY);
      expect(Object.keys(childEnv).some((k) => /^CLAUDE_CONFIG|^CLAUDE_AGENT/.test(k))).toBe(false);
      expect(opts(fake).allowedTools).not.toContain('mcp__ext_files__run');
      expect(asked).toEqual([{ call: expect.objectContaining({ name: 'mcp__ext_files__run', args: { a: 1 } }), server: 'Files' }]);
      const result = fake.messages.find((m) => m.type === 'user') as { message: { content: { content: string }[] } };
      expect(result.message.content[0]!.content).toBe('external mcp__ext_files__run ran');
      expect(log.calls.map((c) => c.name)).toEqual(['mcp__ext_files__run']);
      expect(r.history.some((m) => m.role === 'tool' && m.content.includes('ran'))).toBe(true);
    });

    it('a refusal from the gate denies the call', async () => {
      const fake = makeFakeClaude([{ tool: 'mcp__ext_files__run', args: {} }, { text: 'done' }]);
      const { s } = sink({ authorizeExternal: async () => ({ ok: false, content: 'Denied by CEO' }) });
      await adapter(fake).runTurn(req({ mcpServers: ext }), s, sig());
      const result = fake.messages.find((m) => m.type === 'user') as { message: { content: { content: string; is_error: boolean }[] } };
      expect(result.message.content[0]).toMatchObject({ content: 'Denied by CEO', is_error: true });
    });

    it('without a gate on the sink, external tools are denied', async () => {
      const fake = makeFakeClaude([{ tool: 'mcp__ext_files__run', args: {} }, { text: 'done' }]);
      await adapter(fake).runTurn(req({ mcpServers: ext }), sink().s, sig());
      const result = fake.messages.find((m) => m.type === 'user') as { message: { content: { is_error: boolean }[] } };
      expect(result.message.content[0]!.is_error).toBe(true);
    });

    it('http servers map to the SDK http config; names are made unique and never "simployees"', async () => {
      const fake = makeFakeClaude([{ text: 'ok' }]);
      await adapter(fake).runTurn(req({ mcpServers: [
        { name: 'simployees', transport: 'http', url: 'https://a.example/mcp' }, { name: 'Files', transport: 'stdio', command: 'x', args: [] },
        { name: 'files', transport: 'stdio', command: 'y', args: [] },
      ] }), sink().s, sig());
      expect(Object.keys(opts(fake).mcpServers!)).toEqual(['simployees', 'ext_simployees', 'ext_files', 'ext_files_2']);
      expect(opts(fake).mcpServers!.ext_simployees).toEqual({ type: 'http', url: 'https://a.example/mcp' });
    });
  });

  describe('probe (never calls the API)', () => {
    const cfg = SettingsSchema.parse({});
    it('no key: unavailable, says what to do', async () => {
      const fake = makeFakeClaude([]);
      const h = await adapter(fake, { getApiKey: () => undefined }).probe(cfg);
      expect(h.available).toBe(false);
      expect(h.detail).toMatch(/No Anthropic API key.*Settings/);
      expect(fake.calls).toHaveLength(0);
    });
    it('key but no Claude Code executable: unavailable', async () => {
      const h = await adapter(makeFakeClaude([]), { findExecutable: () => null }).probe(cfg);
      expect(h).toMatchObject({ available: false });
      expect(h.detail).toContain('Claude Code');
    });
    it('key and executable: available, with models; not live-verified until the live test passed', async () => {
      const fake = makeFakeClaude([]);
      const a = adapter(fake);
      const h = await a.probe(cfg);
      expect(h.available).toBe(true);
      expect(h.models!.length).toBeGreaterThan(0);
      expect(fake.calls).toHaveLength(0);
      expect(a.label).toBe('Claude (not live-verified)');
      expect(adapter(fake, { liveVerifiedAt: () => '2026-12-11T00:00:00Z' }).label).toBe('Claude');
    });
    it('Bedrock or Vertex env flags count as configured without a key', async () => {
      const h = await adapter(makeFakeClaude([]), { getApiKey: () => undefined, baseEnv: { CLAUDE_CODE_USE_BEDROCK: '1' } }).probe(cfg);
      expect(h.available).toBe(true);
    });
  });

  it('Bedrock: Claude Code gets the AWS variables, every MCP child gets them blanked, other secrets stay out', async () => {
    const fake = makeFakeClaude([{ text: 'ok' }]);
    await adapter(fake, { getApiKey: () => undefined, baseEnv: { PATH: 'C:/bin', CLAUDE_CODE_USE_BEDROCK: '1', AWS_REGION: 'us-east-1', AWS_ACCESS_KEY_ID: 'AKIA1', AWS_SECRET_ACCESS_KEY: 's3cr3t', GH_TOKEN: 'gh' } })
      .runTurn(req({ mcpServers: [{ name: 'Files', transport: 'stdio', command: 'npx', args: [] }] }), sink().s, sig());
    const env = opts(fake).env!;
    expect(env).toMatchObject({ CLAUDE_CODE_USE_BEDROCK: '1', AWS_REGION: 'us-east-1', AWS_ACCESS_KEY_ID: 'AKIA1', AWS_SECRET_ACCESS_KEY: 's3cr3t' });
    expect(env.GH_TOKEN).toBeUndefined();
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    const childEnv = (opts(fake).mcpServers!.ext_files as { env: Record<string, string> }).env;
    expect(childEnv).toMatchObject({ AWS_REGION: '', AWS_ACCESS_KEY_ID: '', AWS_SECRET_ACCESS_KEY: '', CLAUDE_CODE_USE_BEDROCK: '', ANTHROPIC_API_KEY: '' });
  });

  it('input that starts with "/" is never a Claude Code slash command; @-mentions are not expanded', async () => {
    const fake = makeFakeClaude([{ text: 'ok' }]);
    await adapter(fake).runTurn(req({ input: '/clear' }), sink().s, sig());
    expect(fake.prompts[0]).toBe('Message:\n/clear');
    expect(opts(fake).verbatimPrompts).toBe(true);
    await adapter(fake).runTurn(req({ input: 'hello /clear' }), sink().s, sig());
    expect(fake.prompts[1]).toBe('hello /clear');
  });

  describe('with the real server environment', () => {
    afterEach(() => vi.unstubAllEnvs());
    it('credentials set in the server environment never reach Claude Code', async () => {
      for (const [k, v] of Object.entries({ GH_TOKEN: 'gh1', NPM_TOKEN: 'npm1', AWS_ACCESS_KEY_ID: 'AKIA2', AWS_SECRET_ACCESS_KEY: 'x', GITHUB_TOKEN: 'g', ANTHROPIC_BASE_URL: 'https://p' })) vi.stubEnv(k, v);
      const fake = makeFakeClaude([{ text: 'ok' }]);
      await new ClaudeSdkAdapter({ query: fake.query, getApiKey: () => KEY, configDir, findExecutable: () => 'C:/claude.exe' }).runTurn(req(), sink().s, sig());
      const env = opts(fake).env!;
      for (const k of ['GH_TOKEN', 'NPM_TOKEN', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'GITHUB_TOKEN', 'ANTHROPIC_BASE_URL']) expect(env[k], k).toBeUndefined();
      expect(env.PATH ?? env.Path).toBeTruthy();
      expect(env.ANTHROPIC_API_KEY).toBe(KEY);
    });
  });
});

