import { existsSync, lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, posix, relative, resolve, sep, win32 } from 'node:path';
import type { Employee } from '@simployees/shared';
import type { AppContext } from '../../context';
import type { Activation } from '../../orchestrator/sessions';
import { ToolDenied } from '../registry';
import { ownWorktreeContaining, workspaceForActivation } from '../../git/worktrees';

// Windows device names open devices, not files, whatever folder they are in; COM¹-³ and LPT¹-³ count too (SEC-8).
const DEVICE = /^(con|prn|aux|nul|com[\d¹²³]|lpt[\d¹²³]|conin\$|conout\$)(\..*)?$/i;

/**
 * The single resolver for an employee's workspace root. For an activation working on a task of a connected code
 * project the employee is a member of: their own worktree of that project (made by the scheduler before the turn).
 * Otherwise a working directory set in the Studio (re-checked on every use), else `<dataDir>/workspaces/<employeeId>`,
 * created on demand. Without an activation, the employee's running activation is used.
 */
export function workspaceRootFor(ctx: AppContext, employee: Employee, activation?: Pick<Activation, 'refType' | 'refId'>): string {
  const act = activation ?? runningActivation(ctx, employee.id);
  const ws = workspaceForActivation(ctx, employee, act);
  if (ws) return ws.path;
  // a working directory set in the Studio, re-checked on every use; one that is no longer allowed is ignored
  const chosen = employee.workingDir ? allowedWorkingDir(ctx, employee.workingDir, employee.id) : null;
  const root = chosen ?? join(ctx.dataDir, 'workspaces', employee.id);
  mkdirSync(root, { recursive: true });
  return root;
}

/** The employee's running activation (what a tool call during a turn works for). */
export function runningActivation(ctx: AppContext, employeeId: string): Pick<Activation, 'refType' | 'refId'> | undefined {
  return ctx.db.raw.prepare(
    "SELECT ref_type AS refType, ref_id AS refId FROM activations WHERE employee_id = ? AND status = 'running' ORDER BY started_at DESC, rowid DESC LIMIT 1",
  ).get(employeeId) as Pick<Activation, 'refType' | 'refId'> | undefined;
}

/**
 * A working directory the CEO may give an employee: an absolute folder strictly inside `<dataDir>/workspaces`, or
 * inside that employee's own active project worktree (never another member's, so no two employees share a working
 * tree); never the data dir itself (database, secrets, token), with no device names, and no junction or symlink on
 * the way that leads outside. Returns the normalised path, or null.
 */
export function allowedWorkingDir(ctx: AppContext, dir: string, employeeId?: string): string | null {
  if (typeof dir !== 'string' || dir.includes('\0') || /^[\\/]{2}/.test(dir) || !isAbsolute(dir)) return null; // UNC, relative
  if (process.platform === 'win32' && !/^[a-zA-Z]:[\\/]/.test(dir)) return null; // a rooted path without a drive letter
  const abs = resolve(dir);
  const own = employeeId ? ownWorktreeContaining(ctx.db, employeeId, abs) : undefined;
  const base = own ? own.path : join(ctx.dataDir, 'workspaces');
  if (!inside(base, abs) || (!own && relative(base, abs) === '')) return null;
  if (relative(base, abs).split(/[\\/]+/).some((s) => DEVICE.test(s) || s.includes(':'))) return null;
  if (!existsSync(base)) return null; // workspaces is created at boot (openContext), a worktree by the server
  let near = abs;
  while (!existsSync(near)) near = dirname(near);
  return inside(realpathSync.native(base), realpathSync.native(near)) ? abs : null;
}

function inside(root: string, p: string): boolean {
  const rel = relative(root, p);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/**
 * Resolves an agent-supplied relative path inside `root`, or throws ToolDenied. Rejects absolute paths,
 * drive letters, UNC paths, `:` (alternate data streams), device names and `..` escapes, then checks the
 * real path of the nearest existing ancestor so a junction or symlink cannot lead outside.
 * Returns the real path (ancestor realpath + the not-yet-existing rest).
 */
export function resolveInJail(root: string, p: string): string {
  const deny = (why: string) => new ToolDenied(`Path "${p}" is not allowed: ${why}. Use a path relative to your workspace.`);
  if (typeof p !== 'string' || p.includes('\0')) throw deny('invalid path');
  if (win32.isAbsolute(p) || posix.isAbsolute(p) || /^[a-zA-Z]:/.test(p)) throw deny('absolute paths, drive letters and UNC paths are outside your workspace');
  if (p.includes(':')) throw deny('":" is not allowed in file names');
  const segments = p.split(/[\\/]+/).filter(Boolean);
  if (segments.some((s) => DEVICE.test(s))) throw deny('device names are not files');

  const realRoot = realpathSync.native(root);
  const target = resolve(realRoot, p);
  if (!inside(realRoot, target)) throw deny('it is outside your workspace');

  // lstat, not existsSync: existsSync follows links, so a dangling link or junction would look like a new path and a
  // write would follow it outside the workspace (SEC-6). The nearest entry that exists must resolve.
  let existing = target;
  while (!lstatSync(existing, { throwIfNoEntry: false })) {
    const up = dirname(existing);
    if (up === existing) throw deny('no existing parent folder');
    existing = up;
  }
  let real: string;
  try {
    real = realpathSync.native(existing);
  } catch {
    throw deny('it goes through a link that leads nowhere');
  }
  if (!inside(realRoot, real)) throw deny('it leads outside your workspace through a link');
  const rest = relative(existing, target);
  return rest ? join(real, rest) : real;
}

/** The workspace-relative form of a resolved path, with forward slashes, for messages to the model. */
export function relInJail(root: string, abs: string): string {
  return relative(realpathSync.native(root), abs).split(sep).join('/') || '.';
}
