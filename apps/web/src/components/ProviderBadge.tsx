const LABELS: Record<string, string> = { ollama: 'Ollama', 'claude-sdk': 'Claude', 'claude-cli': 'Claude Code CLI', mock: 'Mock (simulated)', demo: 'Demo (simulated)' };

export const providerLabel = (id: string) => LABELS[id] ?? id;

/** Provider name with the model in mono, e.g. "Ollama · qwen2.5:7b". */
export function ProviderBadge({ provider, model, stacked }: { provider: string; model?: string | null; stacked?: boolean }) {
  // stacked (table cells): the model sits under the provider and wraps, so a long model name is never cut to "mo…"
  if (stacked) {
    return (
      <span className="flex min-w-0 flex-col gap-0.5 text-small">
        <span className="text-ink-2">{providerLabel(provider)}</span>
        {model ? <span className="break-all font-mono text-label text-ink">{model}</span> : null}
      </span>
    );
  }
  return (
    <span className="inline-flex min-w-0 items-baseline gap-1.5 text-small">
      <span className="text-ink-2">{providerLabel(provider)}</span>
      {model ? <><span aria-hidden className="text-muted">·</span><span className="truncate font-mono text-label text-ink">{model}</span></> : null}
    </span>
  );
}
