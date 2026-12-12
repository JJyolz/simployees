/**
 * Reads a SKILL.md as plain text: optional front matter (`name`, `description`) between `---` lines, then the body.
 * Nothing in it is run, fetched or installed: code blocks and install commands stay text that the CEO can read.
 * Only simple `key: value` lines (and a folded `key: >` block) are understood; anything else is ignored.
 */
export const SKILL_MAX_BYTES = 100 * 1024;

export class SkillParseError extends Error {}

const unquote = (v: string) => v.trim().replace(/^(['"])(.*)\1$/, '$2').trim();

export function parseSkillMd(text: string, fileName?: string): { name: string; description: string; instructions: string } {
  const src = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const fields: Record<string, string> = {};
  let body = src;
  const m = /^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(src);
  if (m) {
    body = src.slice(m[0].length);
    let key: string | null = null;
    for (const line of m[1]!.split('\n')) {
      const kv = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
      if (kv) {
        key = kv[1]!.toLowerCase();
        const v = kv[2]!.trim();
        fields[key] = /^[>|][+-]?$/.test(v) ? '' : unquote(v);
      } else if (key && /^\s+\S/.test(line)) {
        fields[key] = `${fields[key] ? `${fields[key]} ` : ''}${line.trim()}`;
      } else {
        key = null;
      }
    }
  }
  const fromFile = fileName?.replace(/^.*[\\/]/, '').replace(/\.md$/i, '');
  const name = (fields.name || (fromFile && fromFile.toUpperCase() !== 'SKILL' ? fromFile : '') || '').slice(0, 80);
  if (!name) throw new SkillParseError('The SKILL.md needs a name: add "name: …" to its front matter.');
  const instructions = body.trim();
  if (!instructions) throw new SkillParseError('The SKILL.md has no instructions after its front matter.');
  return { name, description: (fields.description ?? '').slice(0, 500), instructions };
}
