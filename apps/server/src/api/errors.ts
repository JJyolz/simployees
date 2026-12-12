import type { FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { redact } from '../events/redact';

export type ErrorCode = 'validation' | 'not_found' | 'conflict' | 'forbidden' | 'limit' | 'provider_unavailable'
  | 'escalation_requires_confirmation' | 'invalid_proposal' | 'confirmation_required' | 'gone'
  | 'switching_mode' | 'internal_error' | 'idempotency_key_reuse';

export class ApiError extends Error {
  /** `details` are extra fields of the error body, e.g. the escalation reasons. */
  constructor(public status: number, public code: ErrorCode, message: string, public details?: Record<string, unknown>) {
    super(message);
  }
}

export const notFound = (what: string) => new ApiError(404, 'not_found', `${what} not found`);
export const invalid = (msg: string) => new ApiError(400, 'validation', msg);

export function registerErrors(app: FastifyInstance): void {
  app.setErrorHandler((err: any, _req, reply) => {
    if (err instanceof ApiError) {
      return reply.status(err.status).send({ error: { code: err.code, message: err.message, ...err.details } });
    }
    if (err instanceof ZodError) {
      const message = err.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ');
      return reply.status(400).send({ error: { code: 'validation', message } });
    }
    if (err?.statusCode >= 400 && err.statusCode < 500) {
      return reply.status(err.statusCode).send({ error: { code: 'validation', message: err.message } });
    }
    // the only server log: unhandled errors, masked
    console.error(String(redact(`Internal error: ${err?.stack ?? err?.message ?? String(err)}`)));
    return reply.status(500).send({ error: { code: 'internal_error', message: 'internal error' } });
  });
  app.setNotFoundHandler((_req, reply) =>
    reply.status(404).send({ error: { code: 'not_found', message: 'route not found' } }));
}

/** The CEO reused an Idempotency-Key for a different message: refused, so the new text is never silently dropped. */
export const keyReused = () => new ApiError(409, 'idempotency_key_reuse',
  'This Idempotency-Key was already used for a different message. Use a new key for a new message.');

/** A thread or loop limit stopped the action. */
export class LimitError extends ApiError {
  constructor(message: string) {
    super(409, 'limit', message);
  }
}
