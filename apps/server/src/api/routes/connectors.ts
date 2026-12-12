import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../../context';
import { render } from '../../connectors/claudeCode/adapter';
import { getEmployee } from '../../org/repo';
import { buildSystemPrompt } from '../../orchestrator/prompt';
import { ApiError, notFound } from '../errors';

/**
 * Settings › Providers › Connect CLI. A neutral list of command-line connectors; only Claude Code is implemented.
 * Nothing here signs in, logs out or reads credentials: the user signs in through the CLI itself.
 */
const Connect = z.object({
  consent: z.object({ cloud: z.boolean(), sharedPlan: z.boolean(), extraUsageOff: z.boolean() }).strict(),
  caps: z.object({ maxCalls: z.number().int(), maxMinutes: z.number() }).strict(),
}).strict();

export function connectorRoutes(app: FastifyInstance, ctx: AppContext): void {
  const cc = () => {
    if (!ctx.claudeCode) throw new ApiError(409, 'conflict', ctx.mode === 'demo' ? 'The demo company is open; CLI connectors work only in your live company.' : 'CLI connectors are not available in this server.');
    return ctx.claudeCode;
  };
  app.get('/api/connectors', async () => [
    { id: 'claude-cli', label: 'Claude Code CLI', implemented: true, status: ctx.claudeCode?.status() ?? null, unavailable: ctx.claudeCode ? null : 'Only in your live company.' },
    { id: 'codex-cli', label: 'Codex CLI', implemented: false, status: null, unavailable: 'Not supported yet.' },
  ]);
  app.post('/api/connectors/claude-cli/check', async () => { cc().check(); return cc().status(); });
  app.post('/api/connectors/claude-cli/connect', async (req) => cc().connect(Connect.parse(req.body ?? {})));
  app.post('/api/connectors/claude-cli/disconnect', async () => cc().disconnect());
  app.post('/api/connectors/claude-cli/resume', async () => cc().resume());
  // a real call: only on an explicit request that repeats the consent to send the previewed text
  app.post('/api/connectors/claude-cli/test', async (req) => {
    z.object({ send: z.literal(true) }).strict().parse(req.body ?? {});
    const ac = new AbortController();
    req.raw.on('close', () => { if (!req.raw.complete) ac.abort(); });
    return cc().test(ac.signal);
  });
  // what one decision step of this employee would send (the conversation part is a placeholder)
  app.get('/api/connectors/claude-cli/preview', async (req) => {
    const id = (req.query as { employeeId?: string }).employeeId;
    if (!id) return { kind: 'test', ...cc().testPreview() };
    const e = getEmployee(ctx.db, id);
    if (!e) throw notFound('employee');
    const session = ctx.orchestrator.startSession(e.id);
    const system = buildSystemPrompt(ctx, e, { input: '(the message or task that starts the turn)', refType: null, refId: null } as never);
    const tools = ctx.orchestrator.toolHost.toolsFor(e, session);
    const prompt = render({ sessionId: session.id, model: '', system, history: [], input: '(the message or task that starts the turn)', tools, cwd: '', maxSteps: 1 }, [{ role: 'user', content: '(the message or task that starts the turn)' }]);
    return { kind: 'employee', employeeId: e.id, system: 'Simployees decision-step instructions (fixed)', prompt, actions: tools.map((t) => t.name) };
  });
}
