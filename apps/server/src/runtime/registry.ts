import type { ProviderId, Settings } from '@simployees/shared';
import type { ProviderHealth, RuntimeAdapter } from './types';

const HEALTH_TTL_MS = 10_000;

export class AdapterRegistry {
  private adapters = new Map<ProviderId, RuntimeAdapter>();
  private cache: { at: number; value: Partial<Record<ProviderId, ProviderHealth>> } | null = null;

  register(a: RuntimeAdapter): void {
    this.adapters.set(a.id, a);
    this.cache = null;
  }

  get(id: ProviderId): RuntimeAdapter {
    const a = this.adapters.get(id);
    if (!a) throw new Error(`No runtime adapter registered for provider "${id}"`);
    return a;
  }

  /** Forget the cached health, e.g. after a credential changed. */
  invalidate(): void {
    this.cache = null;
  }

  list(): RuntimeAdapter[] {
    return [...this.adapters.values()];
  }

  /** Probes every registered adapter; result cached for 10 s. */
  async health(settings: Settings): Promise<Partial<Record<ProviderId, ProviderHealth>>> {
    if (this.cache && Date.now() - this.cache.at < HEALTH_TTL_MS) return this.cache.value;
    const entries = await Promise.all(this.list().map(async (a) => {
      try {
        return [a.id, await a.probe(settings)] as const;
      } catch (e) {
        return [a.id, { available: false, detail: e instanceof Error ? e.message : String(e) }] as const;
      }
    }));
    const value = Object.fromEntries(entries) as Partial<Record<ProviderId, ProviderHealth>>;
    this.cache = { at: Date.now(), value };
    return value;
  }
}
