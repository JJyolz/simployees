import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../../context';
import { refuseInDemo } from '../../demo/mode';
import { audit } from '../../events/audit';
import { AnthropicKey, anthropicKeySource, deleteAnthropicKey, saveAnthropicKey } from '../../runtime/claude-sdk/secrets';

const PutBody = z.object({ apiKey: AnthropicKey }).strict();

/**
 * The Anthropic API key, write-only: responses say whether a key is configured and where it comes from, never the key.
 * Nothing about the key is logged or audited beyond the fact that it was set or removed.
 */
export function secretRoutes(app: FastifyInstance, ctx: AppContext): void {
  const view = () => {
    const source = anthropicKeySource(ctx.dataDir);
    return { configured: source !== null, source };
  };
  app.get('/api/secrets/anthropic', async () => view());
  app.put('/api/secrets/anthropic', async (req) => {
    refuseInDemo(ctx, 'Changing the Anthropic API key');
    const { apiKey } = PutBody.parse(req.body ?? {});
    saveAnthropicKey(ctx.dataDir, apiKey);
    audit(ctx.db, 'ceo', 'secret.set', 'anthropic', { configured: true });
    ctx.adapters.invalidate();
    return view();
  });
  app.delete('/api/secrets/anthropic', async () => {
    refuseInDemo(ctx, 'Removing the Anthropic API key');
    deleteAnthropicKey(ctx.dataDir);
    audit(ctx.db, 'ceo', 'secret.delete', 'anthropic', { configured: false });
    ctx.adapters.invalidate();
    return view();
  });
}
