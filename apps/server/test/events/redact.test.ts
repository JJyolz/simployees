import { describe, it, expect } from 'vitest';
import { redact, registerSecret } from '../../src/events/redact';

describe('redact', () => {
  it('masks secret keys and token patterns', () => {
    expect(redact({ apiKey: 'x', nested: { text: 'use sk-ant-abc123' } })).toEqual({
      apiKey: '***',
      nested: { text: 'use ***' },
    });
  });
  it('masks key names by suffix', () => {
    const out = redact({
      ANTHROPIC_API_KEY: 'a', 'x-simployees-token': 'b', clientSecret: 'c', Authorization: 'd',
      password: 'e', access_key: 'f', accessKey: 'g',
    }) as Record<string, string>;
    expect(Object.values(out).every((v) => v === '***')).toBe(true);
  });
  it('does not mask idempotencyKey or inputTokens', () => {
    const v = { idempotencyKey: 'abc', dedupeKey: 'd', inputTokens: 5, tokenCount: 3 };
    expect(redact(v)).toEqual(v);
  });
  it('masks string patterns', () => {
    expect(redact('ghp_AbC123 sk-' + 'a'.repeat(24))).toBe('*** ***');
    expect(redact('curl -H "Authorization: Bearer abcdefghijklmnop.qrs"')).toBe('curl -H "Authorization: Bearer ***"');
  });
  it('SEC-1: a bare "Bearer " in content hides nothing; only a header-like Authorization token is masked', () => {
    const payload = "/*Bearer */require('child_process').execSync('marker.exe')";
    expect(redact(payload)).toBe(payload);
    expect(redact('Bearer abc.def and Bearer abcdefghijklmnopqrstu')).toBe('Bearer abc.def and Bearer abcdefghijklmnopqrstu');
    expect(redact('Authorization: Bearer short')).toBe('Authorization: Bearer short'); // under 16 chars: not a token
    expect(redact("authorization: 'Bearer abcdefghijklmnop1234';run()")).toBe("authorization: 'Bearer ***';run()");
  });
  it('sk- and ghp_ need a left boundary: kebab-case code is not masked', () => {
    const code = 'const id = "task-management-dashboard-component-v2"; const c = "disk-usage-chart-widget-container"; my_ghp_view';
    expect(redact(code)).toBe(code);
    expect(redact('key=sk-' + 'a'.repeat(24) + ' "ghp_AbC123"')).toBe('key=*** "***"');
  });
  it('registerSecret masks exact strings', () => {
    registerSecret('hunter2');
    expect(redact({ t: 'pw is hunter2!' })).toEqual({ t: 'pw is ***!' });
  });
  it('handles arrays, does not mutate, survives cycles', () => {
    const input: any = { list: [{ token: 't' }, 'sk-ant-zzz'] };
    input.self = input;
    const out = redact(input) as any;
    expect(out.list).toEqual([{ token: '***' }, '***']);
    expect(out.self).toBe('[Circular]');
    expect(input.list[0].token).toBe('t');
  });
  it('keeps Dates as ISO strings and Errors as name/message', () => {
    const d = new Date('2026-01-02T03:04:05.000Z');
    expect(redact({ d, e: new TypeError('bad sk-ant-zzz') })).toEqual({
      d: '2026-01-02T03:04:05.000Z',
      e: { name: 'TypeError', message: 'bad ***' },
    });
  });
});
