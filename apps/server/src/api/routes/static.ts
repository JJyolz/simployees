import { existsSync, readFileSync, statSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AppContext } from '../../context';
import { ApiError, notFound } from '../errors';
import { tokenMatches } from '../security';

const DEFAULT_DIST = fileURLToPath(new URL('../../../../web/dist', import.meta.url));

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function decodedPath(url: string): string {
  const raw = url.split('?')[0] ?? '/';
  try { return decodeURIComponent(raw); } catch { return raw; }
}

/**
 * Serves the built web app. The page routes are public (the browser has no token yet); the
 * index.html response carries the token in a meta tag. /api and /ws never become public: a path
 * that only reached the catch-all keeps the token gate and the standard 404.
 */
export async function staticRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const root = resolve(ctx.cfg.webDist ?? DEFAULT_DIST);
  await app.register(fastifyStatic, { root, serve: false });

  const sendIndex = (reply: FastifyReply) => {
    const file = resolve(root, 'index.html');
    if (!existsSync(file)) {
      return reply.status(503).type('text/plain').send('The web app is not built yet. Run "npm run build", or use "npm run dev" and open http://127.0.0.1:5173.');
    }
    const page = readFileSync(file, 'utf8');
    if (!page.includes('</head>')) {
      app.log.error(`${file} has no </head>; cannot inject the token`);
      return reply.status(500).type('text/plain').send('The built index.html has no </head>, so the app cannot get its token. Rebuild with "npm run build".');
    }
    const meta = `<meta name="simployees-token" content="${escapeHtml(ctx.token)}">`;
    const html = page.replace('</head>', () => `${meta}</head>`);
    return reply.header('cache-control', 'no-store').type('text/html; charset=utf-8').send(html);
  };

  const pub = { config: { public: true } };
  app.get('/', pub, async (_req, reply) => sendIndex(reply));
  app.get('/*', pub, async (req: FastifyRequest, reply) => {
    const path = decodedPath(req.url);
    const lower = path.toLowerCase();
    if (lower === '/api' || lower.startsWith('/api/') || lower === '/ws' || lower.startsWith('/ws/')) {
      if (!tokenMatches(ctx.token, req.headers['x-simployees-token'])) throw new ApiError(401, 'forbidden', 'missing or invalid token');
      throw notFound('route');
    }
    const file = resolve(root, '.' + path);
    const rel = relative(root, file);
    const inside = rel !== '' && !rel.startsWith('..') && !rel.startsWith(sep) && !/^[a-zA-Z]:/.test(rel);
    if (inside && rel !== 'index.html' && existsSync(file) && statSync(file).isFile()) {
      return reply.sendFile(rel.split(sep).join('/'));
    }
    return sendIndex(reply);
  });
}
