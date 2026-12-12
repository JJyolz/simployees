import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export type FakeReply = { status?: number; json?: unknown; raw?: string } | 'hang';
export type FakeHandler = (body: any, n: number, path: string) => FakeReply;

export async function startFakeOllama(handler: FakeHandler) {
  let n = 0;
  const requests: { path: string; body: any }[] = [];
  const server: Server = createServer((rq: IncomingMessage, rs: ServerResponse) => {
    let data = '';
    rq.on('data', (c) => { data += c; });
    rq.on('end', () => {
      const body = data ? JSON.parse(data) : undefined;
      requests.push({ path: rq.url ?? '', body });
      const r = handler(body, ++n, rq.url ?? '');
      if (r === 'hang') return;
      rs.writeHead(r.status ?? 200, { 'content-type': 'application/json' });
      rs.end(r.raw ?? JSON.stringify(r.json ?? {}));
    });
  });
  await new Promise<void>((res) => server.listen(0, '127.0.0.1', res));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url, requests,
    close: () => new Promise<void>((res) => { server.closeAllConnections(); server.close(() => res()); }),
  };
}

export const textReply = (content: string, extra: object = {}) =>
  ({ json: { message: { role: 'assistant', content }, done: true, prompt_eval_count: 10, eval_count: 5, ...extra } });
export const toolReply = (name: string, args: unknown, id = 'call_1') =>
  ({ json: { message: { role: 'assistant', content: '', tool_calls: [{ id, function: { index: 0, name, arguments: args } }] }, done: true, prompt_eval_count: 10, eval_count: 5 } });
