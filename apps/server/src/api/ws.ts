import type { FastifyInstance } from 'fastify';
import { requestCompany, type AppContext } from '../context';
import { tokenMatches } from './security';

export function registerWs(app: FastifyInstance, ctx: AppContext): void {
  app.get('/ws', { websocket: true }, (socket, req) => {
    const q = req.query as { token?: string; since?: string };
    if (!tokenMatches(ctx.token, q.token)) {
      socket.close(4401, 'unauthorized');
      return;
    }
    const host = ctx.modeHost;
    const company = requestCompany.getStore() ?? host.current!;
    if (host.switching || company !== host.current) {
      socket.close(1013, 'switching mode'); // the client reconnects with backoff
      return;
    }
    const send = (o: unknown) => socket.send(JSON.stringify(o));
    send({ type: 'hello', seq: company.bus.latestSeq() });
    if (q.since !== undefined) {
      let cursor = Number(q.since);
      if (Number.isFinite(cursor)) {
        for (;;) {
          const batch = company.bus.since(cursor);
          for (const e of batch) send(e);
          if (batch.length < 500) break;
          cursor = batch[batch.length - 1]!.seq;
        }
      }
    }
    // Replay above is synchronous, as is emit(), so no event can fall between replay and subscribe.
    const unsubscribe = company.bus.subscribe((e) => send(e));
    // the demo activity plays only while someone watches
    host.clients.add(socket);
    company.demo?.setClients(host.clients.size);
    const gone = () => {
      unsubscribe();
      host.clients.delete(socket);
      company.demo?.setClients(host.clients.size);
    };
    socket.on('close', gone);
    socket.on('error', gone);
  });
}
