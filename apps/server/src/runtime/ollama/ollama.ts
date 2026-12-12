import type { Settings } from '@simployees/shared';
import { runToolLoop } from '../../agent-loop/loop';
import { redact } from '../../events/redact';
import type { ProviderHealth, RuntimeAdapter, TurnRequest, TurnResult, TurnSink } from '../types';
import { DEFAULT_CALL_TIMEOUT_MS, ollamaChat, ollamaTags } from './client';

export class OllamaAdapter implements RuntimeAdapter {
  id = 'ollama' as const;
  label = 'Ollama (local)';
  capabilities = { resume: true, interrupt: true, usage: 'measured' as const };

  /** getUrl is read per call so a settings change applies without restart. */
  constructor(private getUrl: () => string, private callTimeoutMs = DEFAULT_CALL_TIMEOUT_MS) {}

  async probe(cfg: Settings): Promise<ProviderHealth> {
    let models: string[];
    try { models = await ollamaTags(cfg.ollamaUrl); }
    catch (e) {
      const why = e instanceof Error && !/^Ollama not reachable/.test(e.message) ? ` (${redact(e.message)})` : '';
      return { available: false, detail: `Ollama not reachable at ${cfg.ollamaUrl} — start Ollama${why}` };
    }
    if (!models.includes(cfg.defaultModel)) {
      return { available: false, detail: `model ${cfg.defaultModel} not pulled — run: ollama pull ${cfg.defaultModel}`, models };
    }
    return { available: true, detail: `Ollama ready (${models.length} model${models.length === 1 ? '' : 's'})`, models };
  }

  runTurn(req: TurnRequest, sink: TurnSink, signal: AbortSignal): Promise<TurnResult> {
    const url = this.getUrl();
    return runToolLoop({
      chat: (msgs, tools, sig) => ollamaChat(url, req.model, msgs, tools, sig, this.callTimeoutMs, req.responseSchema),
      req, sink, signal,
    });
  }
}
