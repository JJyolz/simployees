import type { ProviderId } from '@simployees/shared';

/** Providers whose output is not real agent work. */
export const SIMULATED_PROVIDERS: readonly string[] = ['mock', 'demo'] satisfies ProviderId[];

/** Marks simulated work (mock test agents, the demo company). Never omitted where simulated output is shown. */
export function SimulatedBadge() {
  return (
    <span className="inline-flex h-5 shrink-0 items-center rounded-sm border border-[var(--simulated)] px-1.5 font-mono text-label font-medium text-[var(--simulated)]">
      SIMULATED
    </span>
  );
}
