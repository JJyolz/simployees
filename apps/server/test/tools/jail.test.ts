import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { resolveInJail } from '../../src/tools/workspace/jail';

const base = mkdtempSync(join(tmpdir(), 'simployees-jail-'));
const root = join(base, 'root');
const outside = join(base, 'outside');
mkdirSync(join(root, 'src'), { recursive: true });
mkdirSync(outside, { recursive: true });
afterAll(() => rmSync(base, { recursive: true, force: true }));

function makeJunction(): boolean {
  if (process.platform !== 'win32') return false;
  try {
    execFileSync('cmd.exe', ['/d', '/c', 'mklink', '/J', join(root, 'link'), outside], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

describe('workspace jail', () => {
  it.each([
    ['../x'], ['C:\\Windows\\x'], ['C:x'], ['\\\\server\\share'], ['//server/share'], ['/etc/passwd'],
    ['a/../../x'], ['src\\..\\..\\x'], ['file.txt:stream'], ['CON'], ['src/nul.txt'], ['a\0b'],
    ['com\u00b9'], ['COM\u00b2.txt'], ['src/lpt\u00b3'], ['LPT\u00b9.log'],
  ])('rejects %j', (p) => {
    expect(() => resolveInJail(root, p)).toThrow();
  });

  it('resolves relative paths inside the root, including files that do not exist yet', () => {
    const real = realpathSync.native(root);
    expect(resolveInJail(root, 'src/a.ts')).toBe(join(real, 'src', 'a.ts'));
    expect(resolveInJail(root, 'new/dir/b.ts')).toBe(join(real, 'new', 'dir', 'b.ts'));
    expect(resolveInJail(root, 'src/../c.ts')).toBe(join(real, 'c.ts'));
    expect(resolveInJail(root, '.')).toBe(real);
  });

  it('rejects a junction pointing outside the root (skipped when mklink is unavailable)', (ctx) => {
    if (!makeJunction()) return ctx.skip();
    expect(() => resolveInJail(root, 'link')).toThrow(/outside/);
    expect(() => resolveInJail(root, 'link/secret.txt')).toThrow(/outside/);
    expect(() => resolveInJail(root, 'link/new/deeper.txt')).toThrow(/outside/);
  });

  it('SEC-6: refuses a dangling junction or link instead of treating it as a new path', () => {
    // a junction needs no symlink privilege on Windows; on other systems this is a plain dangling symlink
    symlinkSync(join(outside, 'notyet'), join(root, 'dangjunc'), 'junction');
    expect(() => resolveInJail(root, 'dangjunc')).toThrow(/link/);
    expect(() => resolveInJail(root, 'dangjunc/x.txt')).toThrow(/link/);
    expect(() => resolveInJail(root, 'dangjunc/a/b.txt')).toThrow(/link/);
    // an ordinary new path next to it is still fine
    expect(resolveInJail(root, 'fresh/x.txt')).toBe(join(realpathSync.native(root), 'fresh', 'x.txt'));
  });
});
