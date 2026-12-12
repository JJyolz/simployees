import { vi } from 'vitest';

export interface Call { method: string; url: string; body: unknown; headers: Record<string, string> }

/** Stubs fetch with a route table: `"GET /api/providers": data` or a function of the body (may return a Response). */
export function mockFetch(routes: Record<string, unknown | ((body: unknown) => unknown)>) {
  const calls: Call[] = [];
  const fn = vi.fn(async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ method, url, body, headers: (init.headers ?? {}) as Record<string, string> });
    const key = `${method} ${url}`;
    if (!(key in routes)) return new Response(JSON.stringify({ error: { code: 'not_found', message: key } }), { status: 404 });
    const r = routes[key];
    const data = typeof r === 'function' ? (r as (b: unknown) => unknown)(body) : r;
    if (data instanceof Response) return data;
    return new Response(JSON.stringify(data), { status: method === 'POST' ? 201 : 200, headers: { 'content-type': 'application/json' } });
  });
  vi.stubGlobal('fetch', fn);
  return calls;
}
