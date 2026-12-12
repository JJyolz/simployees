import { z } from 'zod';
import type { Employee } from '@simployees/shared';
import type { AppContext } from '../context';
import type { Session } from '../orchestrator/sessions';
import type { ToolOutcome, ToolSpec } from '../runtime/types';

/** How dangerous a tool is; the permission policy decides per risk. */
export type Risk = 'safe' | 'message' | 'write' | 'exec' | 'network';

/**
 * One agent tool. `caller` always comes from the session, never from the arguments. `describe` validates
 * the arguments and says exactly what will happen; it is shown to the CEO when the call needs approval.
 * A handler returns the text for the model (ok) or a full outcome; it throws ToolError for failures.
 */
export interface Tool<S extends z.ZodType = z.ZodType> {
  name: string;
  description: string;
  schema: S;
  risk: Risk;
  /** Risks a particular call adds on top of `risk` (e.g. npx also needs `network`); every risk must pass. */
  extraRisks?(args: z.output<S>): Risk[];
  describe?(ctx: AppContext, caller: Employee, args: z.output<S>): string | Promise<string>;
  handler(ctx: AppContext, caller: Employee, session: Session, args: z.output<S>, signal: AbortSignal): Promise<string | ToolOutcome>;
}

export const defineTool = <S extends z.ZodType>(t: Tool<S>): Tool => t as unknown as Tool;

/** A failure explained to the model. */
export class ToolError extends Error {}

/** A security boundary stopped the call (jail escape, shell syntax, blocked address). Audited. */
export class ToolDenied extends ToolError {}

export function toolSpec(t: Tool): ToolSpec {
  // io 'input': arguments with defaults are optional for the model
  const { $schema: _s, ...parameters } = z.toJSONSchema(t.schema, { io: 'input' }) as Record<string, unknown>;
  return { name: t.name, description: t.description, parameters };
}
