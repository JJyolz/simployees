import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { z } from 'zod';
import { defineTool, ToolDenied, ToolError } from '../registry';

export const FETCH_MAX_BYTES = 1024 * 1024;
export const FETCH_TIMEOUT_MS = 20_000;
const MAX_REDIRECTS = 3;
const TEXTUAL = /^(text\/[\w.+-]+|application\/([\w.-]+\+)?json)\s*(;|$)/i;

const blocked = new BlockList();
// loopback, private, link-local, CGNAT, IETF, benchmarking, multicast, reserved and broadcast
for (const [net, bits] of [
  ['0.0.0.0', 8], ['127.0.0.0', 8], ['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['169.254.0.0', 16],
  ['100.64.0.0', 10], ['192.0.0.0', 24], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) {
  blocked.addSubnet(net, bits, 'ipv4');
}
// unspecified + IPv4-compatible (::/96), loopback, NAT64 (and local-use NAT64), IPv4-translated (::ffff:0:0:0/96), 6to4,
// unique-local, link-local, site-local, multicast; the translation ranges embed an IPv4 address that could be private (SEC-8)
for (const [net, bits] of [
  ['::', 96], ['::1', 128], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['::ffff:0:0:0', 96], ['2002::', 16],
  ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
] as const) {
  blocked.addSubnet(net, bits, 'ipv6');
}

/** Non-public addresses (IPv4-mapped IPv6 included). */
export function isBlockedAddress(ip: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  const addr = mapped ? mapped[1]! : ip;
  const family = isIP(addr);
  if (!family) return true;
  return blocked.check(addr, family === 4 ? 'ipv4' : 'ipv6');
}

export interface FetchResult { url: string; status: number; contentType: string; body: string; truncated: boolean }
interface FetchOpts { isBlocked?: (ip: string) => boolean }

/**
 * GET over http(s) to public addresses only. The address check runs inside the socket's DNS lookup, so
 * the address that is checked is the address that is connected to (no DNS rebinding), and it runs again
 * for every redirect, which are followed by hand (at most 3). Text and JSON only, 1 MB cap, 20 s timeout.
 */
export async function fetchUrl(url: string, signal: AbortSignal, opts: FetchOpts = {}): Promise<FetchResult> {
  const isBlocked = opts.isBlocked ?? isBlockedAddress;
  const all = AbortSignal.any([signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)]);
  let current = url;
  for (let hop = 0; ; hop++) {
    const res = await get(current, all, isBlocked);
    const location = res.headers.location;
    if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && location) {
      res.resume();
      if (hop >= MAX_REDIRECTS) throw new ToolError(`Too many redirects (more than ${MAX_REDIRECTS}).`);
      current = new URL(location, current).toString();
      continue;
    }
    const contentType = String(res.headers['content-type'] ?? '');
    if (!TEXTUAL.test(contentType)) {
      res.destroy();
      throw new ToolError(`Refused content type "${contentType || 'unknown'}": fetch_url reads text and JSON only.`);
    }
    const { body, truncated } = await readCapped(res);
    return { url: current, status: res.statusCode ?? 0, contentType, body, truncated };
  }
}

function get(url: string, signal: AbortSignal, isBlocked: (ip: string) => boolean): Promise<IncomingMessage> {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return Promise.reject(new ToolError(`Not a valid URL: ${url}`));
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return Promise.reject(new ToolDenied('Only http and https URLs are allowed.'));
  if (u.username || u.password) return Promise.reject(new ToolDenied('URLs with credentials are not allowed.'));
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const denied = (ip: string) => new ToolDenied(`Address ${ip} (${host}) is blocked: only public internet addresses can be fetched.`);
  // an IP literal never reaches the lookup function
  if (isIP(host) && isBlocked(host)) return Promise.reject(denied(host));
  const lookup: LookupFunction = (hostname, options, cb) => {
    dnsLookup(hostname, { all: true }, (err, addrs: LookupAddress[]) => {
      if (err) return cb(err, '', 0);
      const bad = addrs.find((a) => isBlocked(a.address));
      if (bad || !addrs.length) return cb(denied(bad?.address ?? 'none'), '', 0);
      if ((options as { all?: boolean }).all) return (cb as unknown as (e: null, a: LookupAddress[]) => void)(null, addrs);
      cb(null, addrs[0]!.address, addrs[0]!.family);
    });
  };
  const req = (u.protocol === 'https:' ? httpsRequest : httpRequest)(u, { method: 'GET', lookup, signal, headers: { 'user-agent': 'simployees', accept: 'text/*, application/json' } });
  return new Promise((resolve, reject) => {
    req.on('response', resolve);
    req.on('error', (e) => reject(e instanceof ToolError ? e : signal.aborted ? new ToolError('Fetch timed out or was stopped.') : e));
    req.end();
  });
}

function readCapped(res: IncomingMessage): Promise<{ body: string; truncated: boolean }> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const finish = (truncated: boolean) => resolve({ body: Buffer.concat(chunks).toString('utf8'), truncated });
    res.on('data', (b: Buffer) => {
      const room = FETCH_MAX_BYTES - size;
      if (b.length > room) {
        chunks.push(b.subarray(0, room));
        res.destroy();
        return finish(true);
      }
      chunks.push(b);
      size += b.length;
    });
    res.on('end', () => finish(false));
    res.on('error', reject);
  });
}

export const fetchUrlTool = defineTool({
  name: 'fetch_url',
  description: 'GET a public http(s) URL and return its text or JSON (max 1 MB, 20 s). Local and private network addresses are blocked.',
  risk: 'network',
  schema: z.object({ url: z.string().min(1).max(2000) }),
  describe: (_ctx, _caller, { url }) => `fetch ${url}`,
  handler: async (_ctx, _caller, _s, { url }, signal) => {
    const r = await fetchUrl(url, signal);
    return `${r.status} ${r.contentType} ${r.url}\n${r.body}${r.truncated ? '\n[truncated at 1 MB]' : ''}`;
  },
});
