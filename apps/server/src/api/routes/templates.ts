import type { FastifyInstance } from 'fastify';
import { TEMPLATES } from '../../org/templates';

export function templateRoutes(app: FastifyInstance): void {
  app.get('/api/templates', async () => TEMPLATES);
}
