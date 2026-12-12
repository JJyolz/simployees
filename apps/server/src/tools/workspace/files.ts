import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync, type Dirent } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import type { Employee } from '@simployees/shared';
import type { AppContext } from '../../context';
import { defineTool, ToolDenied, ToolError } from '../registry';
import { relInJail, resolveInJail, workspaceRootFor } from './jail';

export const READ_MAX_BYTES = 256 * 1024;
const LIST_MAX = 500;
const SEARCH_MAX_FILES = 5000;
const SKIP_DIRS = new Set(['.git', 'node_modules']);
const WritePath = z.string().min(1).max(500);

function jailed(ctx: AppContext, caller: Employee, p: string) {
  const root = workspaceRootFor(ctx, caller);
  const abs = resolveInJail(root, p);
  return { root, abs, rel: relInJail(root, abs) };
}

// Windows ignores trailing dots and spaces in names: ".git. " is ".git"
const norm = (name: string) => name.replace(/[. ]+$/, '').toLowerCase();
const GIT_DIR_MARKERS = ['head', 'objects', 'refs'];

/**
 * Writes may not touch git internals: config and hooks there run programs on the next git command.
 * (Git itself is pinned to `<workspace>/.git` and never discovers a repository; this is defence in depth.)
 * Refused: any path segment `.git` (a git dir, or a gitfile pointing at one); any file named HEAD or
 * commondir; `config` or anything under `hooks/` in a folder that looks like a git dir (has HEAD or
 * objects); and any write that would complete a git dir (HEAD + objects + refs in one folder).
 */
function writable(ctx: AppContext, caller: Employee, p: string) {
  const j = jailed(ctx, caller, p);
  const deny = (why: string) => new ToolDenied(`Writing ${j.rel} is not allowed: ${why}.`);
  const segs = j.rel.split('/');
  if (segs.some((s) => norm(s) === '.git')) throw deny('it is inside .git or is a .git file');
  if (['head', 'commondir'].includes(norm(segs.at(-1)!))) throw deny('files named HEAD or commondir make folders look like git repositories');
  const realRoot = realpathSync.native(j.root);
  // check every folder from the workspace root down to the file's parent
  for (let i = 0; i < segs.length; i++) {
    const dir = join(realRoot, ...segs.slice(0, i));
    const below = segs.slice(i).map(norm);
    let names: string[] = [];
    try {
      names = readdirSync(dir).map(norm);
    } catch {
      // folder does not exist yet: it holds nothing but what this write creates
    }
    const looksGit = names.includes('head') || names.includes('objects');
    if (looksGit && ((below.length === 1 && (below[0] === 'config' || below[0] === 'head')) || below[0] === 'hooks')) {
      throw deny('that folder looks like a git directory');
    }
    const after = new Set([...names, below[0]!]);
    if (GIT_DIR_MARKERS.every((m) => after.has(m))) throw deny('it would turn the folder into a git directory');
  }
  return j;
}

function readText(abs: string, rel: string): string {
  const st = statSync(abs, { throwIfNoEntry: false });
  if (!st) throw new ToolError(`File not found: ${rel}`);
  if (!st.isFile()) throw new ToolError(`${rel} is not a file.`);
  if (st.size > READ_MAX_BYTES) throw new ToolError(`${rel} is ${st.size} bytes; read_file reads at most 256 KB.`);
  return readFileSync(abs, 'utf8');
}

export const listDirTool = defineTool({
  name: 'list_dir',
  description: 'List a folder in your workspace. Folders end with "/".',
  risk: 'safe',
  schema: z.object({ path: z.string().max(500).default('.') }),
  handler: async (ctx, caller, _s, { path }) => {
    const { abs, rel } = jailed(ctx, caller, path);
    let entries: Dirent[];
    try {
      entries = readdirSync(abs, { withFileTypes: true });
    } catch {
      throw new ToolError(`Not a folder: ${rel}`);
    }
    const lines = entries.slice(0, LIST_MAX).map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
    if (entries.length > LIST_MAX) lines.push(`… ${entries.length - LIST_MAX} more`);
    return lines.length ? `${rel}:\n${lines.join('\n')}` : `${rel} is empty.`;
  },
});

export const readFileTool = defineTool({
  name: 'read_file',
  description: 'Read a text file in your workspace (max 256 KB).',
  risk: 'safe',
  schema: z.object({ path: z.string().min(1).max(500) }),
  handler: async (ctx, caller, _s, { path }) => {
    const { abs, rel } = jailed(ctx, caller, path);
    return readText(abs, rel);
  },
});

export const searchFilesTool = defineTool({
  name: 'search_files',
  description: 'Find lines containing some text (case-insensitive) in the files of your workspace. Skips .git and node_modules.',
  risk: 'safe',
  schema: z.object({
    query: z.string().min(1).max(200), path: z.string().max(500).default('.'),
    maxResults: z.number().int().min(1).max(200).default(50),
  }),
  handler: async (ctx, caller, _s, { query, path, maxResults }) => {
    const { root, abs } = jailed(ctx, caller, path);
    const needle = query.toLowerCase();
    const hits: string[] = [];
    let files = 0;
    const walk = (dir: string) => {
      let entries: Dirent[];
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (hits.length >= maxResults || files >= SEARCH_MAX_FILES) return;
        if (e.isSymbolicLink()) continue; // junctions and symlinks may lead outside the workspace
        const p = join(dir, e.name);
        if (e.isDirectory()) {
          if (!SKIP_DIRS.has(e.name)) walk(p);
          continue;
        }
        if (!e.isFile()) continue;
        files++;
        if (statSync(p).size > READ_MAX_BYTES) continue;
        const lines = readFileSync(p, 'utf8').split(/\r?\n/);
        lines.forEach((line, i) => {
          if (hits.length < maxResults && line.toLowerCase().includes(needle)) {
            hits.push(`${relInJail(root, p)}:${i + 1}: ${line.trim().slice(0, 300)}`);
          }
        });
      }
    };
    walk(abs);
    return hits.length ? hits.join('\n') : `No matches for "${query}".`;
  },
});

/** The start of a write_file result that changed nothing. */
export const NO_CHANGE = 'No change:';

export const writeFileTool = defineTool({
  name: 'write_file',
  description: 'Create or overwrite a text file in your workspace. Parent folders are created.',
  risk: 'write',
  schema: z.object({ path: WritePath, content: z.string().max(1024 * 1024) }),
  describe: (ctx, caller, { path, content }) =>
    `write ${Buffer.byteLength(content)} bytes to ${writable(ctx, caller, path).rel} in its workspace`,
  handler: async (ctx, caller, _s, { path, content }) => {
    const { abs, rel } = writable(ctx, caller, path);
    // P1: an identical rewrite changes nothing, and says so (verification does not count it as an edit)
    if (existsSync(abs) && statSync(abs).isFile() && readFileSync(abs, 'utf8') === content) return `${NO_CHANGE} ${rel} already has exactly this content.`;
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
    return `Wrote ${Buffer.byteLength(content)} bytes to ${rel}.`;
  },
});

export const editFileTool = defineTool({
  name: 'edit_file',
  description: 'Replace one exact piece of text in a file in your workspace. oldText must appear exactly once.',
  risk: 'write',
  schema: z.object({ path: WritePath, oldText: z.string().min(1).max(256 * 1024), newText: z.string().max(256 * 1024) }),
  describe: (ctx, caller, { path, oldText, newText }) =>
    `edit ${writable(ctx, caller, path).rel} in its workspace: replace ${oldText.length} characters with ${newText.length}`,
  handler: async (ctx, caller, _s, { path, oldText, newText }) => {
    const { abs, rel } = writable(ctx, caller, path);
    const text = readText(abs, rel);
    const count = text.split(oldText).length - 1;
    if (count !== 1) {
      throw new ToolError(count ? `oldText appears ${count} times in ${rel}; include more context so it appears once.` : `oldText was not found in ${rel}.`);
    }
    writeFileSync(abs, text.replace(oldText, () => newText));
    return `Edited ${rel}.`;
  },
});
