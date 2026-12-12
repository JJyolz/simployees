import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';

const REPO = fileURLToPath(new URL('../..', import.meta.url));

/** Dev only: reads the server's local token on every page load and puts it in a meta tag, as the server does in production. */
export function simployeesToken(): Plugin {
  return {
    name: 'simployees-token',
    apply: 'serve',
    transformIndexHtml() {
      const dataDir = process.env.SIMPLOYEES_DATA_DIR || join(REPO, 'data');
      let token = '';
      try { token = readFileSync(join(dataDir, '.local-token'), 'utf8').trim(); } catch { /* server not started yet */ }
      return [{ tag: 'meta', attrs: { name: 'simployees-token', content: token }, injectTo: 'head' }];
    },
  };
}
