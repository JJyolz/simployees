import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import type { Settings } from '@simployees/shared';
import { buildApp } from '../../src/api/app';
import { closeContext, openContext, type AppContext } from '../../src/context';
import { MockAdapter } from '../../src/runtime/mock/mock';
import type { OrchestratorOptions } from '../../src/orchestrator/scheduler';
import type { RuntimeAdapter } from '../../src/runtime/types';
import { updateSettings } from '../../src/settings';

export const TEST_PORT = 4317;

export async function makeTestApp(
  opts: { adapters?: RuntimeAdapter[]; settings?: Partial<Settings>; orchestrator?: OrchestratorOptions; webDist?: string; commands?: 'box' | 'host' } = {},
) {
  const given = opts.adapters ?? [];
  const mock = (given.find((a) => a.id === 'mock') as MockAdapter | undefined) ?? new MockAdapter();
  const adapters = given.includes(mock) ? given : [mock, ...given];
  const dataDir = mkdtempSync(join(tmpdir(), 'simployees-test-'));
  const ctx: AppContext = await openContext(
    { host: '127.0.0.1', port: TEST_PORT, dataDir, allowRemote: false, webDist: opts.webDist },
    // older tool and git tests run commands on the host to test the host-side safeguards; isolation tests pass 'box'
    { adapters, orchestrator: opts.orchestrator, commands: opts.commands ?? 'host' },
  );
  updateSettings(ctx.db, { defaultProvider: 'mock', ...opts.settings });
  const app: FastifyInstance = await buildApp(ctx);
  await app.ready();
  const token = ctx.token;
  const inject = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: unknown): Promise<LightMyRequestResponse> =>
    app.inject({
      method, url, payload: body as object | undefined,
      headers: { host: `127.0.0.1:${TEST_PORT}`, 'x-simployees-token': token },
    });
  return {
    app, ctx, token, inject, mock,
    async close() {
      await app.close();
      await closeContext(ctx);
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}
