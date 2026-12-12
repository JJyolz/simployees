import type { Autonomy, PermissionProfile } from './enums';

export interface AccessLevel {
  permissionProfile: PermissionProfile; autonomy: Autonomy; permissions: Record<string, unknown>;
  /** Names of the MCP servers assigned to the employee: their tools run outside the Simployees approval control. */
  mcpServers?: string[];
}

/** The escalation an assigned MCP server is (Claude runs its tools; Simployees cannot check what they do). */
export const mcpEscalation = (name: string) => `Can use MCP server ${name} (tools outside Simployees approval control)`;

const RAISED_RISKS: Record<string, string> = { write: 'write files', exec: 'run commands', network: 'use the internet' };
/** What the standard profile decides per risk: the baseline a custom profile is compared with. */
const STANDARD: Record<string, string> = { safe: 'allow', message: 'allow', write: 'ask', exec: 'ask', network: 'deny' };
const RANK: Record<string, number> = { deny: 0, ask: 1, allow: 2 };

/**
 * What in these settings goes beyond the safe default (standard profile, assisted autonomy): the builder profile,
 * autonomous work, a custom profile with any decision more permissive than the standard profile's, or an MCP server.
 * The Studio asks the CEO to confirm new escalations; Hire with AI flags them in a proposal.
 */
export function escalations(a: AccessLevel): string[] {
  const out: string[] = [];
  if (a.permissionProfile === 'builder') out.push('Builder profile: may write files (with approval while assisted) and use the network with approval');
  if (a.permissionProfile === 'custom') {
    // any decision more permissive than the standard baseline (a missing or invalid entry is deny)
    for (const [risk, what] of Object.entries(RAISED_RISKS)) {
      const d = a.permissions?.[risk];
      if (typeof d !== 'string' || !(d in RANK) || RANK[d]! <= RANK[STANDARD[risk]!]!) continue;
      out.push(d === 'allow' ? `Custom permissions: may ${what} (${risk}) without asking` : `Custom permissions: may ask to ${what} (${risk}), which the standard profile never allows`);
    }
  }
  if (a.autonomy === 'autonomous') out.push('Autonomous: works on messages and tasks without approval for allowed actions');
  for (const name of a.mcpServers ?? []) out.push(mcpEscalation(name));
  return out;
}

/** The escalations `next` has that `current` did not. */
export function newEscalations(current: AccessLevel, next: AccessLevel): string[] {
  const had = new Set(escalations(current));
  return escalations(next).filter((e) => !had.has(e));
}
