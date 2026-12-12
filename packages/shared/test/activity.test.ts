import { describe, expect, it } from 'vitest';
import { activityForTool, HireInput } from '../src';

describe('activityForTool', () => {
  it('maps tools to activities', () => {
    expect(activityForTool('write_file', {})).toBe('coding');
    expect(activityForTool('commit_work', { message: 'feat: x' })).toBe('coding');
    expect(activityForTool('read_file', {})).toBe('reading');
    expect(activityForTool('run_command', { argv: ['npx', 'vitest'] })).toBe('testing');
    expect(activityForTool('run_tests', {})).toBe('testing');
    expect(activityForTool('run_command', { argv: ['node', 'x.js'] })).toBe('debugging');
    expect(activityForTool('send_message', {})).toBe('communicating');
    expect(activityForTool('fetch_url', {})).toBe('researching');
    expect(activityForTool('request_approval', {})).toBe('awaiting_approval');
    expect(activityForTool('report_completion', {})).toBe('completed');
    expect(activityForTool('mystery', {})).toBe('thinking');
  });
  it('tolerates non-object args', () => {
    expect(activityForTool('run_command', 'not-an-object')).toBe('debugging');
    expect(activityForTool('run_command', null)).toBe('debugging');
  });
});

describe('HireInput', () => {
  it('validates', () => {
    expect(HireInput.safeParse({ name: 'Ada', role: 'Dev', provider: 'mock' }).success).toBe(true);
    expect(HireInput.safeParse({ name: '', role: 'Dev', provider: 'mock' }).success).toBe(false);
    expect(HireInput.safeParse({ name: 'Ada', role: 'Dev', provider: 'nope' }).success).toBe(false);
  });
});
