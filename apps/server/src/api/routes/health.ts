import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../../context';
import { getCompany, listDepartments, listEmployees } from '../../org/repo';
import { getSettings } from '../../settings';
import { employeeView } from './employees';
import { isolation } from '../../tools/workspace/sandbox';

/**
 * Team contract: what this build supports, so the web app checks instead of guessing. A flag is true only for a feature
 * that is built and tested here. overnight: the feature exists; every run still needs the CEO's opt-in and all its gates (see overnight/service.ts).
 */
export const CAPABILITIES = { p0: true, taskEvidence: true, taskNudge: true, objectivePlan: true, objectiveProposals: true, overnight: true } as const;

export function healthRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/health', { config: { public: true } }, async () => ({ ok: true }));
  app.get('/api/bootstrap', async () => ({
    company: getCompany(ctx.db),
    settings: getSettings(ctx.db),
    departments: listDepartments(ctx.db),
    employees: listEmployees(ctx.db).map((e) => employeeView(ctx, e)),
    seq: ctx.bus.latestSeq(),
    testMode: !!ctx.testMode,
    mode: ctx.mode,
    // isolation: commands run inside the OS sandbox here (false means they are refused, never run on the host)
    capabilities: { ...CAPABILITIES, cliConnector: !!ctx.claudeCode, isolation: ctx.commands === 'box' && (await isolation()).available },
  }));
  /** P0 item 3: whether the OS sandbox works here, how, and what its self-test saw. No paths of this computer. */
  app.get('/api/isolation', async () => {
    const i = await isolation();
    return { available: i.available, mechanism: i.mechanism, reason: i.reason, probe: i.probe ?? null, checkedAt: i.checkedAt, commands: ctx.commands };
  });
}
