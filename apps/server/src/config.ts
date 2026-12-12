import { fileURLToPath } from 'node:url';

export interface Config {
  host: string; port: number; dataDir: string; allowRemote: boolean;
  /** Built web app folder; defaults to apps/web/dist. */
  webDist?: string;
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost']);
/** `<repo>/data`: the owner's real data. */
export const DEFAULT_DATA = fileURLToPath(new URL('../../../data', import.meta.url));

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const host = env.SIMPLOYEES_HOST || '127.0.0.1';
  const allowRemote = env.SIMPLOYEES_ALLOW_REMOTE === '1';
  if (!LOOPBACK.has(host) && !allowRemote) {
    throw new Error(`SIMPLOYEES_HOST=${host} is not a loopback address; set SIMPLOYEES_ALLOW_REMOTE=1 to allow it`);
  }
  const port = env.SIMPLOYEES_PORT ? Number(env.SIMPLOYEES_PORT) : 4317;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`invalid SIMPLOYEES_PORT: ${env.SIMPLOYEES_PORT}`);
  return { host, port, dataDir: env.SIMPLOYEES_DATA_DIR || DEFAULT_DATA, allowRemote };
}
