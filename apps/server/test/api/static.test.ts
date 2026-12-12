import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeTestApp, TEST_PORT } from '../helpers/testApp';

let t: Awaited<ReturnType<typeof makeTestApp>>;
afterEach(async () => { await t?.close(); t = undefined as any; });
const host = `127.0.0.1:${TEST_PORT}`;

let webDist: string;
beforeAll(() => {
  const parent = mkdtempSync(join(tmpdir(), 'simployees-web-'));
  writeFileSync(join(parent, 'secret.txt'), 'outside-secret');
  webDist = join(parent, 'dist');
  mkdirSync(webDist);
  writeFileSync(join(webDist, 'index.html'), '<!doctype html><html><head><title>Simployees</title></head><body><div id="root"></div></body></html>');
  mkdirSync(join(webDist, 'assets'));
  writeFileSync(join(webDist, 'assets', 'app.js'), 'console.log("app")');
});

describe('web app serving', () => {
  it('serves index.html at / without a token, with the token in a meta tag', async () => {
    t = await makeTestApp({ webDist });
    const r = await t.app.inject({ method: 'GET', url: '/', headers: { host } });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toMatch(/text\/html/);
    expect(r.body).toContain(`<meta name="simployees-token" content="${t.token}">`);
    expect(r.headers['cache-control']).toBe('no-store');
  });

  it('serves built assets and falls back to index.html for app routes', async () => {
    t = await makeTestApp({ webDist });
    const js = await t.app.inject({ method: 'GET', url: '/assets/app.js', headers: { host } });
    expect(js.statusCode).toBe(200);
    expect(js.body).toContain('console.log');
    const deep = await t.app.inject({ method: 'GET', url: '/employees', headers: { host } });
    expect(deep.statusCode).toBe(200);
    expect(deep.body).toContain('name="simployees-token"');
  });

  it('keeps /api and /ws behind the token', async () => {
    t = await makeTestApp({ webDist });
    expect((await t.app.inject({ method: 'GET', url: '/api/employees', headers: { host } })).statusCode).toBe(401);
    expect((await t.app.inject({ method: 'GET', url: '/api/unknown', headers: { host } })).statusCode).toBe(401);
    expect((await t.app.inject({ method: 'GET', url: '/%61pi/employees', headers: { host } })).statusCode).toBe(401);
    const unknown = await t.inject('GET', '/api/unknown');
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json().error.code).toBe('not_found');
  });

  it('never serves files outside the build folder', async () => {
    t = await makeTestApp({ webDist });
    for (const url of ['/..%2fsecret.txt', '/..%2f..%2fsecret.txt', '/%2e%2e/secret.txt']) {
      const r = await t.app.inject({ method: 'GET', url, headers: { host } });
      expect(r.body).not.toContain('outside-secret');
      expect(r.body).toContain('name="simployees-token"'); // fell back to index.html
    }
  });

  it('HTML-escapes the token it injects', async () => {
    t = await makeTestApp({ webDist });
    t.ctx.token = 'a"><script>x</script>$&\'';
    const r = await t.app.inject({ method: 'GET', url: '/', headers: { host } });
    expect(r.body).toContain('<meta name="simployees-token" content="a&quot;&gt;&lt;script&gt;x&lt;/script&gt;$&amp;&#39;">');
    expect(r.body).not.toContain('<script>x');
  });

  it('fails loudly when index.html has no </head>', async () => {
    const bad = mkdtempSync(join(tmpdir(), 'simployees-web-bad-'));
    writeFileSync(join(bad, 'index.html'), '<html><body>no head</body></html>');
    t = await makeTestApp({ webDist: bad });
    const r = await t.app.inject({ method: 'GET', url: '/', headers: { host } });
    expect(r.statusCode).toBe(500);
    expect(r.body).toMatch(/no <\/head>/);
  });
});
