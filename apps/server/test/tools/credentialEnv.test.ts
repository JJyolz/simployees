import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { configureServerGit, git as serverGit, serverGitConfig } from '../../src/git/git';
import { credentialFreeEnv, disabledHooksPath, gitSafety } from '../../src/tools/workspace/command';

const dir = mkdtempSync(join(tmpdir(), 'simployees-credenv-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** The GIT_CONFIG_KEY_n/VALUE_n pairs as a map. */
function gitConfigPairs(env: Record<string, string>): Record<string, string> {
  const n = Number(env.GIT_CONFIG_COUNT);
  const out: Record<string, string> = {};
  for (let i = 0; i < n; i++) out[env[`GIT_CONFIG_KEY_${i}`]!] = env[`GIT_CONFIG_VALUE_${i}`]!;
  return out;
}

describe('credentialFreeEnv covers git and npm started by agent scripts', () => {
  it('pins credential helper, hooks, fsmonitor and signing through GIT_CONFIG_COUNT', () => {
    const env = credentialFreeEnv(dir);
    const pairs = gitConfigPairs(env);
    expect(Number(env.GIT_CONFIG_COUNT)).toBeGreaterThanOrEqual(5);
    expect(pairs['credential.helper']).toBe('');
    expect(pairs['core.hooksPath']!.startsWith(join(dir, 'hooks-disabled-'))).toBe(true);
    expect(existsSync(pairs['core.hooksPath']!)).toBe(false);
    expect(pairs['core.fsmonitor']).toBe('false');
    expect(pairs['commit.gpgSign']).toBe('false');
    expect(pairs['gpg.program']).toBe(join(dir, 'no-gpg'));
  });

  it('points npm at an empty user config under the safe dir', () => {
    const env = credentialFreeEnv(dir);
    expect(env.NPM_CONFIG_USERCONFIG).toBe(join(dir, 'empty.npmrc'));
    expect(readFileSync(env.NPM_CONFIG_USERCONFIG!, 'utf8')).toBe('');
  });

  it('rewrites the empty gitconfig and npmrc on every use', () => {
    const env = credentialFreeEnv(dir);
    writeFileSync(env.GIT_CONFIG_GLOBAL!, '[credential]\n\thelper = store\n');
    writeFileSync(env.NPM_CONFIG_USERCONFIG!, '//registry.npmjs.org/:_authToken=x\n');
    const again = credentialFreeEnv(dir);
    expect(readFileSync(again.GIT_CONFIG_GLOBAL!, 'utf8')).toBe('');
    expect(readFileSync(again.NPM_CONFIG_USERCONFIG!, 'utf8')).toBe('');
  });
});

describe('the hooks path is a folder that never exists', () => {
  it('a hook a script drops into a shared hooks folder never runs for agent git', () => {
    const repo = mkdtempSync(join(tmpdir(), 'simployees-hookrepo-'));
    const old = join(dir, 'hooks'); // where an empty shared hooks folder used to be
    mkdirSync(old, { recursive: true });
    const marker = join(repo, 'hook-ran.txt').replace(/\\/g, '/');
    writeFileSync(join(old, 'pre-commit'), `#!/bin/sh\necho ran > "${marker}"\n`, { mode: 0o755 });
    const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(dir, 'empty.gitconfig') };
    const git = (args: string[], e: NodeJS.ProcessEnv) => execFileSync('git', args, { cwd: repo, env: e, windowsHide: true, encoding: 'utf8' });
    git(['init', '-q', '-b', 'main'], env);
    writeFileSync(join(repo, 'a.txt'), 'a');
    git(['add', '-A'], env);
    const id = ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid'];
    // control: pointed at the old folder, the hook does run
    git([...id, '-c', `core.hooksPath=${old}`, 'commit', '-q', '-m', 'control'], env);
    expect(existsSync(marker)).toBe(true);
    rmSync(marker);
    // the agent's environment and forced config: it does not
    const safety = gitSafety(dir, repo);
    writeFileSync(join(repo, 'b.txt'), 'b');
    git(['add', '-A'], { ...env, ...credentialFreeEnv(dir) });
    git([...safety.args, ...id, 'commit', '-q', '-m', 'agent'], { ...env, ...safety.env });
    expect(existsSync(marker)).toBe(false);
    git([...id, 'commit', '-q', '--allow-empty', '-m', 'env only'], { ...env, ...credentialFreeEnv(dir) });
    expect(existsSync(marker)).toBe(false);
    expect(existsSync(gitConfigPairs(credentialFreeEnv(dir))['core.hooksPath']!)).toBe(false);
    rmSync(repo, { recursive: true, force: true });
  });
});

describe('P2: the hooks path an agent can see is never used by anyone else', () => {
  const hooksOf = (cfg: string[]) => cfg.find((c) => c.startsWith('core.hooksPath='))!.slice('core.hooksPath='.length);

  it('the server git hooks path is not in any agent env, and each agent run gets its own path', () => {
    const safe = join(dir, 'git-safe');
    configureServerGit(dir);
    const server = hooksOf(serverGitConfig());
    const agentEnv = credentialFreeEnv(safe);
    const agentGit = gitSafety(safe, join(dir, 'wt'));
    expect(JSON.stringify(agentEnv)).not.toContain(server);
    expect(JSON.stringify(agentGit)).not.toContain(server);
    expect(gitConfigPairs(agentEnv)['core.hooksPath']).not.toBe(gitConfigPairs(credentialFreeEnv(safe))['core.hooksPath']);
    expect(hooksOf(serverGitConfig())).not.toBe(server); // a fresh, never-created folder on every server git run too
    expect(disabledHooksPath(safe)).not.toBe(disabledHooksPath(safe));
  });

  it('a hook planted at the path an agent saw never runs for a later server git or agent git', async () => {
    const safe = join(dir, 'git-safe');
    configureServerGit(dir);
    const repo = mkdtempSync(join(tmpdir(), 'simployees-p2repo-'));
    const marker = join(repo, 'hook-ran.txt').replace(/\\/g, '/');
    const env = { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(dir, 'empty.gitconfig') };
    const id = ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid'];
    await serverGit(['init', '-q', '-b', 'main'], repo, { env });
    // what an approved agent script reads from its own environment, then fills with a hook
    const seen = gitConfigPairs(credentialFreeEnv(safe))['core.hooksPath']!;
    mkdirSync(seen, { recursive: true });
    writeFileSync(join(seen, 'pre-commit'), `#!/bin/sh\necho ran > "${marker}"\n`, { mode: 0o755 });
    writeFileSync(join(repo, 'a.txt'), 'a');
    await serverGit(['add', '-A'], repo, { env });
    const c = await serverGit([...id, 'commit', '-q', '-m', 'server'], repo, { env });
    expect(c.code).toBe(0);
    expect(existsSync(marker)).toBe(false);
    const agent = gitSafety(safe, repo);
    execFileSync('git', [...agent.args, ...id, 'commit', '-q', '--allow-empty', '-m', 'agent'], { cwd: repo, env: { ...process.env, ...env, ...agent.env }, windowsHide: true });
    expect(existsSync(marker)).toBe(false);
    rmSync(repo, { recursive: true, force: true });
  });
});
