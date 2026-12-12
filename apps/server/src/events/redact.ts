const MASK = '***';
const SECRET_KEY = /(api[_-]?key|secret|token|password|authorization|access[_-]?key)$/i;
// High-confidence key formats only. A generic pattern such as /Bearer\s+\S+/ would let agent-written content hide
// code from the CEO behind the word "Bearer" (SEC-1), so a bearer token is masked only in a header-like context
// ("Authorization: Bearer <16+ token chars>"), and only the token itself.
const PATTERNS: [RegExp, string][] = [
  // a left boundary, so kebab-case code such as task-management-… is not masked
  [/(?<![\w-])sk-ant-[\w-]+/g, MASK], [/(?<![\w-])sk-[\w-]{20,}/g, MASK], [/(?<!\w)ghp_\w+/g, MASK],
  [/(authorization["']?\s*[:=]\s*["']?Bearer\s+)[A-Za-z0-9._~+\/=-]{16,}/gi, `$1${MASK}`],
];
const secrets = new Set<string>();

/** Mask an exact string wherever it appears in redacted output. */
export function registerSecret(s: string): void {
  if (s) secrets.add(s);
}

function redactString(s: string): string {
  let out = s;
  for (const secret of secrets) out = out.split(secret).join(MASK);
  for (const [p, to] of PATTERNS) out = out.replace(p, to);
  return out;
}

/** Returns a masked deep copy; never mutates the input. Cycles become '[Circular]'. */
export function redact(value: unknown): unknown {
  const ancestors = new Set<object>();
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return redactString(v);
    if (v === null || typeof v !== 'object') return v;
    if (v instanceof Date) return v.toISOString();
    if (v instanceof Error) return { name: v.name, message: redactString(v.message) };
    if (ancestors.has(v)) return '[Circular]';
    ancestors.add(v);
    try {
      if (Array.isArray(v)) return v.map(walk);
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v)) out[k] = SECRET_KEY.test(k) ? MASK : walk(val);
      return out;
    } finally {
      ancestors.delete(v);
    }
  };
  return walk(value);
}
