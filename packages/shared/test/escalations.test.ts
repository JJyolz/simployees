import { describe, expect, it } from 'vitest';
import { escalations, newEscalations } from '../src';

const base = { permissionProfile: 'standard', autonomy: 'assisted', permissions: {} } as const;

describe('escalations', () => {
  it('standard and below, assisted or manual: nothing', () => {
    expect(escalations(base)).toEqual([]);
    expect(escalations({ ...base, permissionProfile: 'readonly', autonomy: 'manual' })).toEqual([]);
  });

  it('builder, autonomous and custom allows on write/exec/network are escalations', () => {
    expect(escalations({ ...base, permissionProfile: 'builder' })).toHaveLength(1);
    expect(escalations({ ...base, autonomy: 'autonomous' })).toHaveLength(1);
    const c = escalations({ ...base, permissionProfile: 'custom', permissions: { write: 'allow', exec: 'ask', network: 'allow', safe: 'allow' } });
    expect(c).toHaveLength(2);
    expect(c.join(' ')).toMatch(/write/i);
    expect(c.join(' ')).toMatch(/network|internet/i);
  });

  it('a custom decision more permissive than the standard baseline is an escalation (ask on network)', () => {
    const c = escalations({ ...base, permissionProfile: 'custom', permissions: { network: 'ask', write: 'ask', exec: 'ask', safe: 'allow', message: 'allow' } });
    expect(c).toHaveLength(1);
    expect(c[0]).toMatch(/network|internet/i);
    expect(escalations({ ...base, permissionProfile: 'custom', permissions: { write: 'deny', exec: 'ask' } })).toEqual([]);
  });

  it('newEscalations lists only what the change adds', () => {
    const cur = { ...base, permissionProfile: 'builder' as const };
    expect(newEscalations(cur, { ...cur, autonomy: 'autonomous' })).toHaveLength(1);
    expect(newEscalations(cur, cur)).toEqual([]);
    expect(newEscalations(cur, { ...base })).toEqual([]);
  });

  it('every assigned MCP server is an escalation, and only new ones are new', () => {
    const one = { ...base, mcpServers: ['Files'] };
    expect(escalations(one)).toEqual(['Can use MCP server Files (tools outside Simployees approval control)']);
    expect(newEscalations(one, { ...base, mcpServers: ['Files', 'Docs'] })).toEqual(['Can use MCP server Docs (tools outside Simployees approval control)']);
    expect(newEscalations(one, { ...base, mcpServers: [] })).toEqual([]);
  });
});
