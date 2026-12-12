import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { requestCompany, type AppContext } from '../context';
import { ApiError } from './errors';

const LOCAL_HOSTNAMES = new Set(['127.0.0.1', 'localhost']);

export function tokenMatches(expected: string, given: unknown): boolean {
  if (typeof given !== 'string' || !given) return false;
  const h = (s: string) => createHash('sha256').update(s).digest();
  return timingSafeEqual(h(expected), h(given));
}

function originAllowed(origin: string): boolean {
  try {
    return LOCAL_HOSTNAMES.has(new URL(origin).hostname);
  } catch {
    return false;
  }
}

const SWITCHING = 'switching mode, try again in a moment';

export function registerSecurity(app: FastifyInstance, ctx: AppContext): void {
  const allowedHosts = new Set([`127.0.0.1:${ctx.cfg.port}`, `localhost:${ctx.cfg.port}`]);
  const host = ctx.modeHost;
  const companyOf = new WeakMap<FastifyRequest, AppContext>();
  const counted = new WeakSet<FastifyRequest>();
  // Each request belongs to the company open when it arrives; one made by another request (the command palette's
  // actions) belongs to that request's company. Everything the handler does runs in that company.
  app.addHook('onRequest', (req, _reply, done) => {
    const company = requestCompany.getStore() ?? host.current!;
    companyOf.set(req, company);
    requestCompany.run(company, done);
  });
  app.addHook('onRequest', async (req: FastifyRequest) => {
    if (!allowedHosts.has(req.headers.host ?? '')) throw new ApiError(403, 'forbidden', 'host not allowed');
    // Classify by the matched route, never the raw URL (percent-encoding changes the raw path).
    const route = req.routeOptions?.url;
    const isWs = route === '/ws';
    const safeMethod = req.method === 'GET' || req.method === 'HEAD';
    const origin = req.headers.origin;
    if (origin !== undefined && (!safeMethod || isWs) && !originAllowed(origin)) {
      throw new ApiError(403, 'forbidden', 'origin not allowed');
    }
    // /ws checks its own token so it can close with 4401 instead of an HTTP error.
    // Everything else, including unmatched routes, needs the token unless the route opts out.
    const isPublic = (req.routeOptions?.config as { public?: boolean } | undefined)?.public === true;
    if (!isWs && !isPublic && !tokenMatches(ctx.token, req.headers['x-simployees-token'])) {
      throw new ApiError(401, 'forbidden', 'missing or invalid token');
    }
    // during a mode switch, and for a request of a company that is no longer open: 503 (a second switch gets its 409)
    if (isWs || route === '/api/health' || (route === '/api/mode' && req.method === 'POST')) return;
    const company = companyOf.get(req)!;
    if (host.switching || company !== host.current) throw new ApiError(503, 'switching_mode', SWITCHING);
    company.requests++;
    counted.add(req);
  });
  const finished = async (req: FastifyRequest) => {
    if (counted.delete(req)) companyOf.get(req)!.requests--;
  };
  app.addHook('onResponse', finished);
  app.addHook('onRequestAbort', finished);
  // A request that was still running when a switch began answers 503, whatever it managed to do: it may only have
  // written to its own company, and its database is closed by now or about to be.
  app.addHook('onSend', async (req, reply, payload) => {
    if (!counted.has(req) || !companyOf.get(req)!.lifetime.signal.aborted) return payload;
    reply.code(503).type('application/json; charset=utf-8');
    return JSON.stringify({ error: { code: 'switching_mode', message: SWITCHING } });
  });
}
