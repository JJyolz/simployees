import { afterEach, expect, it } from 'vitest';
import { makeTestApp } from '../helpers/testApp';

let t: Awaited<ReturnType<typeof makeTestApp>>;
afterEach(() => t.close());

it('lists mock available, no claude-sdk, and requires the token', async () => {
  t = await makeTestApp();
  const res = await t.inject('GET', '/api/providers');
  expect(res.statusCode).toBe(200);
  const list = res.json() as { id: string; available: boolean; models: string[]; capabilities: unknown }[];
  expect(list.find((p) => p.id === 'mock')).toMatchObject({ available: true, models: ['mock'] });
  expect(list.some((p) => p.id === 'claude-sdk')).toBe(false);
  const anon = await t.app.inject({ method: 'GET', url: '/api/providers', headers: { host: '127.0.0.1:4317' } });
  expect(anon.statusCode).toBe(401);
});
