import { ApiError } from '../api/errors';

/**
 * The server-side gate for access escalations (builder profile, custom allows on write/exec/network, autonomous).
 * Any request that would create or change an employee with more access than before must carry
 * `confirmEscalation: true`, which a client sends only after showing the CEO the reasons. Without it: 409
 * `escalation_requires_confirmation` with the reasons, and nothing is written.
 */
export const CONFIRM_KEY = 'confirmEscalation';

/** Splits the confirmation flag off a request body, so the strict schemas never see it. */
export function takeConfirm(body: unknown): { body: unknown; confirmed: boolean } {
  if (!body || typeof body !== 'object' || Array.isArray(body) || !Object.hasOwn(body, CONFIRM_KEY)) return { body, confirmed: false };
  const { [CONFIRM_KEY]: flag, ...rest } = body as Record<string, unknown>;
  return { body: rest, confirmed: flag === true };
}

export function requireConfirm(reasons: string[], confirmed: boolean): void {
  if (reasons.length && !confirmed) {
    throw new ApiError(409, 'escalation_requires_confirmation',
      `This gives more access than the safe default: ${reasons.join('; ')}. Confirm to continue.`, { reasons });
  }
}
