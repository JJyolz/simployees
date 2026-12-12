import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { fetchUrl, isBlockedAddress } from '../../src/tools/workspace/fetch';
import { fast, toolKit, type T } from './setup';

let server: Server;
let port = 0;
beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === '/text') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('hello'); }
    if (req.url === '/json') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"a":1}'); }
    if (req.url === '/png') { res.writeHead(200, { 'content-type': 'image/png' }); return res.end('x'); }
    if (req.url === '/big') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('x'.repeat(1_200_000)); }
    if (req.url === '/to-blocked') { res.writeHead(302, { location: 'http://127.0.0.2:1/' }); return res.end(); }
    if (req.url === '/loop') { res.writeHead(302, { location: '/loop' }); return res.end(); }
    if (req.url === '/hop') { res.writeHead(301, { location: '/text' }); return res.end(); }
    res.writeHead(404); res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));
let t: T;
afterEach(async () => { await t?.close(); t = undefined as any; });

// the test server is on loopback, so the tests allow exactly 127.0.0.1 and nothing else private
const onlyTestServer = (ip: string) => ip !== '127.0.0.1';
const sig = () => new AbortController().signal;

describe('fetch_url', () => {
  it.each([
    ['127.0.0.1', true], ['127.9.9.9', true], ['::1', true], ['10.1.2.3', true], ['172.16.0.1', true], ['172.31.255.255', true],
    ['192.168.1.1', true], ['169.254.169.254', true], ['0.0.0.0', true], ['fc00::1', true], ['fd12::1', true], ['fe80::1', true],
    ['::ffff:127.0.0.1', true], ['::', true],
    ['100.64.0.1', true], ['100.127.255.255', true], ['198.18.0.1', true], ['198.19.255.255', true], ['224.0.0.1', true],
    ['239.255.255.250', true], ['240.0.0.1', true], ['255.255.255.255', true], ['192.0.0.8', true], ['64:ff9b::7f00:1', true],
    ['::7f00:1', true], ['::ffff:7f00:1', true], ['::ffff:0:7f00:1', true], ['::ffff:0:808:808', true], ['2002:7f00:1::1', true], ['2002::1', true],
    ['64:ff9b:1::7f00:1', true], ['fec0::1', true], ['ff02::1', true], ['100.128.0.1', false], ['198.20.0.1', false], ['192.0.1.1', false], ['8.8.8.8', false], ['172.32.0.1', false], ['2606:4700::1111', false],
  ])('isBlockedAddress(%s) = %s', (ip, blocked) => {
    expect(isBlockedAddress(ip)).toBe(blocked);
  });

  it('denies loopback, private hosts and non-http schemes', async () => {
    await expect(fetchUrl('http://127.0.0.1:4317', sig())).rejects.toThrow(/blocked/);
    await expect(fetchUrl('http://[::1]:4317/', sig())).rejects.toThrow(/blocked/);
    await expect(fetchUrl(`http://localhost:${port}/text`, sig())).rejects.toThrow(/blocked/); // DNS path
    await expect(fetchUrl('file:///C:/Windows/win.ini', sig())).rejects.toThrow(/http/);
    await expect(fetchUrl('ftp://example.com/', sig())).rejects.toThrow(/http/);
  });

  it('fetches text and JSON, follows redirects and re-checks each hop', async () => {
    const opts = { isBlocked: onlyTestServer };
    expect((await fetchUrl(`http://127.0.0.1:${port}/text`, sig(), opts)).body).toBe('hello');
    expect((await fetchUrl(`http://127.0.0.1:${port}/json`, sig(), opts)).body).toBe('{"a":1}');
    expect((await fetchUrl(`http://127.0.0.1:${port}/hop`, sig(), opts)).body).toBe('hello');
    await expect(fetchUrl(`http://127.0.0.1:${port}/to-blocked`, sig(), opts)).rejects.toThrow(/blocked/);
    await expect(fetchUrl(`http://127.0.0.1:${port}/loop`, sig(), opts)).rejects.toThrow(/redirect/);
  });

  it('refuses non-text content and caps the body at 1 MB', async () => {
    const opts = { isBlocked: onlyTestServer };
    await expect(fetchUrl(`http://127.0.0.1:${port}/png`, sig(), opts)).rejects.toThrow(/content type/);
    const big = await fetchUrl(`http://127.0.0.1:${port}/big`, sig(), opts);
    expect(big.truncated).toBe(true);
    expect(big.body.length).toBe(1024 * 1024);
  });

  it("the tool denies fetch_url('http://127.0.0.1:4317') with an audit entry", async () => {
    t = await fast();
    const k = toolKit(t);
    const a = k.hire('Ada', { permissionProfile: 'custom', permissions: { network: 'allow' }, autonomy: 'autonomous' });
    const o = await k.call(a, 'fetch_url', { url: 'http://127.0.0.1:4317' });
    expect(o.ok).toBe(false);
    expect(o.content).toMatch(/blocked/);
    expect(k.auditRows('tool.blocked')).toHaveLength(1);
    // standard profile: network is denied outright
    const b = k.hire('Bob');
    expect((await k.call(b, 'fetch_url', { url: 'https://example.com' })).content).toMatch(/Permission denied/);
  });
});
