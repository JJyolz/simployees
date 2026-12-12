import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { AppContext } from '../../context';
import { ApiError } from '../../api/errors';
import {
  checkSignIn, cliAt, detect, fingerprint, resolveExecutable, runCall, scrub,
  type CallResult, type Cli, type Detection, type SignInCheck,
} from './cli';

/**
 * Private trial connector for the user's own Claude Code CLI. Off by default. Its state is machine-local (a file
 * outside the company data folder, never in company exports, backups or git) and holds no account data: only the
 * consents, the trial caps and counters, and where the CLI was found (never shown to the UI).
 */
// Found in the live probe: Claude Code itself adds the signed-in account's e-mail to the model context, even with
// --restricted --safe-mode (no CLAUDE.md rules reach it). Simployees cannot remove it, so the model is told not to repeat it.
export const SYSTEM = 'You are the decision step of an AI employee in Simployees. You cannot run tools yourself. Read the request and answer only with the JSON object the schema describes: a short reply, and at most one proposed action from the list you are given. Never repeat the user\'s e-mail address or any other account detail you may have been given.';
export const TEST_PROMPT = 'This is a connection test from Simployees. Reply with the word "ready" and propose no action.';
const CALL_TIMEOUT_MS = 180_000;
const MAX_PROMPT_CHARS = 32_000;

export interface Caps { maxCalls: number; maxMinutes: number }
interface State {
  enabled: boolean;
  exe: string | null; fp: string | null; version: string | null;
  consent: { cloud: boolean; sharedPlan: boolean; extraUsageOff: boolean; at: string } | null;
  caps: Caps; used: { calls: number; ms: number };
  paused: { kind: 'quota'; at: string; message: string } | null;
  lastModel: string | null;
}
const EMPTY: State = { enabled: false, exe: null, fp: null, version: null, consent: null, caps: { maxCalls: 0, maxMinutes: 0 }, used: { calls: 0, ms: 0 }, paused: null, lastModel: null };

export const machineDir = (env: NodeJS.ProcessEnv = process.env) =>
  env.SIMPLOYEES_MACHINE_DIR || join(env.LOCALAPPDATA || join(homedir(), '.local', 'state'), 'Simployees', 'machine');

const conflict = (m: string) => new ApiError(409, 'conflict', m);

export class ClaudeCodeConnector {
  private file: string;
  private queue: Promise<unknown> = Promise.resolve();
  private active: AbortController | null = null;
  /** The last detection and sign-in check, kept in memory only (allowlisted fields). */
  private last: { detection: Detection; signIn: SignInCheck | null; at: string } | null = null;

  constructor(private ctx: AppContext, private opts: { dir: string; path?: string; launcher?: (exe: string) => Cli }) {
    this.file = join(opts.dir, 'claude-code.json');
  }

  private read(): State {
    try { return { ...EMPTY, ...(JSON.parse(readFileSync(this.file, 'utf8')) as Partial<State>) }; } catch { return { ...EMPTY }; }
  }
  private write(s: State): void {
    mkdirSync(this.opts.dir, { recursive: true });
    writeFileSync(`${this.file}.tmp`, JSON.stringify(s, null, 2));
    renameSync(`${this.file}.tmp`, this.file);
  }
  private cli(exe: string): Cli { return (this.opts.launcher ?? cliAt)(exe); }

  /** Why the connector may not run here at all (demo, remote access, unattended runs). Empty when it may. */
  gates(): string[] {
    const out: string[] = [];
    if (this.ctx.mode !== 'live') out.push('The demo company is open; the connector works only in your live company.');
    if (this.ctx.cfg.allowRemote || !['127.0.0.1', 'localhost'].includes(this.ctx.cfg.host)) {
      out.push('Simployees is reachable from other computers; your Claude plan must never be used for remote clients. Turn remote access off to use it.');
    }
    if (this.ctx.overnight.running()) out.push('An overnight run is on; unattended work never uses your Claude plan.');
    return out;
  }

  /** Detects the CLI and checks its sign-in (no model call). */
  check(): { detection: Detection; signIn: SignInCheck | null } {
    const s = this.read();
    const exe = resolveExecutable({ path: this.opts.path, exclude: [this.ctx.dataDir] }) ?? null;
    const detection = detect(exe ? this.cli(exe) : null);
    const signIn = exe && detection.compatible ? checkSignIn(this.cli(exe)) : null;
    if (exe && detection.compatible) this.write({ ...s, exe, fp: fingerprint(exe), version: detection.version });
    this.last = { detection, signIn, at: new Date().toISOString() };
    return { detection, signIn };
  }

  /** What the UI may see: no path, no account identifiers. */
  status() {
    const s = this.read();
    const remaining = { calls: Math.max(0, s.caps.maxCalls - s.used.calls), minutes: Math.max(0, Math.round((s.caps.maxMinutes * 60_000 - s.used.ms) / 6000) / 10) };
    return {
      provider: 'claude-cli' as const, label: 'Claude Code CLI (your Claude plan)',
      enabled: s.enabled, gates: this.gates(),
      detection: this.last?.detection ?? null, signIn: this.last?.signIn ?? null, checkedAt: this.last?.at ?? null,
      version: s.version, consent: s.consent, caps: s.caps, used: { calls: s.used.calls, minutes: Math.round(s.used.ms / 6000) / 10 }, remaining,
      paused: s.paused, lastModel: s.lastModel, busy: !!this.active,
      dataNotice: 'Everything Simployees sends in a call (the employee instructions, the task and conversation, the allowed actions and their results) is processed by Anthropic in the cloud and counts against your Claude plan limits, shared with your own Claude and Claude Code use.',
    };
  }

  connect(input: { consent: { cloud: boolean; sharedPlan: boolean; extraUsageOff: boolean }; caps: Caps }): ReturnType<ClaudeCodeConnector['status']> {
    const g = this.gates();
    if (g.length) throw conflict(g.join(' '));
    const c = input.consent;
    if (!c.cloud || !c.sharedPlan) throw conflict('Confirm that calls go to Anthropic in the cloud and use your own Claude plan limits.');
    if (!c.extraUsageOff) throw conflict('Confirm that paid extra usage is turned off for your Claude account (Claude settings › Usage). Simployees cannot check this itself.');
    if (!Number.isInteger(input.caps.maxCalls) || input.caps.maxCalls < 1 || input.caps.maxCalls > 500) throw conflict('Set a call cap between 1 and 500.');
    if (!(input.caps.maxMinutes > 0) || input.caps.maxMinutes > 600) throw conflict('Set a time cap between 1 and 600 minutes.');
    const { detection, signIn } = this.check();
    if (!detection.compatible) throw conflict(`${detection.reason} ${detection.next}`);
    if (!signIn?.ok) throw conflict(`${signIn?.reason} ${signIn?.next}`);
    const s = this.read();
    this.write({ ...s, enabled: true, consent: { ...c, at: new Date().toISOString() }, caps: input.caps, used: { calls: 0, ms: 0 }, paused: null });
    this.ctx.adapters.invalidate();
    return this.status();
  }

  /** Cancels the active call and refuses new ones. The CLI stays signed in: Simployees never logs it out. */
  disconnect(): ReturnType<ClaudeCodeConnector['status']> {
    this.write({ ...this.read(), enabled: false });
    this.active?.abort();
    this.ctx.adapters.invalidate();
    return this.status();
  }

  /** After a quota stop: only the CEO resumes. */
  resume(): ReturnType<ClaudeCodeConnector['status']> {
    this.write({ ...this.read(), paused: null });
    this.ctx.adapters.invalidate();
    return this.status();
  }

  /** Why a call may not start now, or null. Cheap: no process is started. */
  refusal(): string | null {
    const g = this.gates();
    if (g.length) return g.join(' ');
    const s = this.read();
    if (!s.enabled) return 'The Claude Code CLI connector is off. Connect it in Settings › Providers.';
    if (s.paused) return `Paused: ${s.paused.message} Resume it in Settings › Providers when your plan limit has reset.`;
    if (s.used.calls >= s.caps.maxCalls) return `The trial call cap (${s.caps.maxCalls}) is used up. Raise it in Settings › Providers to continue.`;
    if (s.used.ms >= s.caps.maxMinutes * 60_000) return `The trial time cap (${s.caps.maxMinutes} minutes) is used up. Raise it in Settings › Providers to continue.`;
    return null;
  }

  /**
   * One guarded call: never two at once; checks the caps, the executable and the sign-in right before starting.
   * A quota answer pauses the connector until the CEO resumes it. Nothing falls back to another provider.
   */
  call(o: { prompt: string; schema: object; model?: string }, signal: AbortSignal): Promise<CallResult> {
    const run = async (): Promise<CallResult> => {
      const no = (failure: CallResult['failure'], message: string): CallResult => ({ ok: false, model: null, ms: 0, usage: {}, failure, message });
      if (signal.aborted) return no('aborted', 'Stopped.');
      const why = this.refusal();
      if (why) return no('auth', why);
      if (o.prompt.length > MAX_PROMPT_CHARS) return no('too_large', `The request is larger than ${MAX_PROMPT_CHARS} characters.`);
      const s = this.read();
      if (!s.exe) return no('auth', 'The CLI was not found. Press Check in Settings › Providers.');
      let fp: string;
      try { fp = fingerprint(s.exe); } catch { return no('auth', 'The Claude Code CLI is no longer where it was found. Press Check in Settings › Providers.'); }
      if (fp !== s.fp) {
        // updated since the last check: compatibility is checked again before anything is sent
        const d = detect(this.cli(s.exe));
        if (!d.compatible) { this.write({ ...this.read(), enabled: false }); return no('auth', `${d.reason} ${d.next} The connector was turned off.`); }
        this.write({ ...this.read(), fp, version: d.version });
      }
      const si = checkSignIn(this.cli(s.exe));
      this.last = { detection: this.last?.detection ?? detect(this.cli(s.exe)), signIn: si, at: new Date().toISOString() };
      if (!si.ok) return no('auth', `${si.reason} ${si.next}`);
      const left = s.caps.maxMinutes * 60_000 - s.used.ms;
      const ac = new AbortController();
      const onAbort = () => ac.abort();
      signal.addEventListener('abort', onAbort, { once: true });
      this.active = ac;
      try {
        const r = await runCall(this.cli(s.exe), { prompt: o.prompt, schema: o.schema, system: SYSTEM, model: o.model, maxTurns: 3, timeoutMs: Math.min(CALL_TIMEOUT_MS, Math.max(5_000, left)) }, ac.signal);
        const now = this.read();
        const paused = r.failure === 'quota' ? { kind: 'quota' as const, at: new Date().toISOString(), message: 'Your Claude plan usage limit was reached.' } : now.paused;
        this.write({ ...now, used: { calls: now.used.calls + 1, ms: now.used.ms + r.ms }, paused, lastModel: r.model ?? now.lastModel });
        if (r.failure === 'quota') {
          this.ctx.bus.emit({ type: 'system.notice', payload: { level: 'warn', scope: 'claude-cli', message: 'The Claude Code CLI connector paused: your Claude plan usage limit was reached. Work is kept; resume it in Settings › Providers.' } });
        }
        return r;
      } finally {
        signal.removeEventListener('abort', onAbort);
        this.active = null;
      }
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => undefined);
    return p;
  }

  /** The exact text of the connection test, shown before anything is sent. */
  testPreview() { return { system: SYSTEM, prompt: TEST_PROMPT }; }

  async test(signal: AbortSignal) {
    const r = await this.call({ prompt: TEST_PROMPT, schema: decisionSchema([]) }, signal);
    return { ok: r.ok && typeof (r.output as { reply?: unknown })?.reply === 'string', model: r.model, ms: r.ms, failure: r.failure ?? null, message: r.message ? scrub(r.message) : null, reply: r.ok ? scrub(String((r.output as { reply?: unknown }).reply ?? '')).slice(0, 200) : null };
  }
}

/** One decision: a reply and at most one action from the allowed list (no action at all when the list is empty). */
export function decisionSchema(tools: string[]): object {
  const action = tools.length
    ? { anyOf: [{ type: 'null' }, { type: 'object', additionalProperties: false, required: ['name', 'args'], properties: { name: { type: 'string', enum: tools }, args: { type: 'object' } } }] }
    : { type: 'null' };
  return { type: 'object', additionalProperties: false, required: ['reply', 'action'], properties: { reply: { type: 'string', maxLength: 4000 }, action } };
}
