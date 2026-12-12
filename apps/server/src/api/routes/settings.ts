import type { FastifyInstance } from 'fastify';
import { SettingsSchema } from '@simployees/shared';
import type { AppContext } from '../../context';
import { audit } from '../../events/audit';
import { damagedSettings, getSettings, overriddenKeys, updateSettings } from '../../settings';
import { pickSent } from '../sent';

export function settingsRoutes(app: FastifyInstance, ctx: AppContext): void {
  // `overridden`: keys test mode sets in memory; the UI shows them as read-only.
  // `damagedKeys`: stored values that could not be read (fallback in use); the UI names them until they are saved.
  const view = () => ({ ...getSettings(ctx.db), overridden: overriddenKeys(ctx.db), damagedKeys: damagedSettings(ctx.db) });
  app.get('/api/settings', async () => view());
  app.patch('/api/settings', async (req) => {
    const patch = pickSent(req.body, SettingsSchema.partial().strict().parse(req.body ?? {}));
    const before = getSettings(ctx.db);
    const next = updateSettings(ctx.db, patch);
    const changes = Object.fromEntries(Object.keys(patch).map((k) => [k, { old: before[k as keyof typeof before], new: next[k as keyof typeof next] }]));
    audit(ctx.db, 'ceo', 'settings.update', 'settings', changes);
    return view();
  });
}
