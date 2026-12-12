/** Only summarize display fields. Never print arbitrary tool payloads or credentials. */
export function describe(value: unknown): string {
  if (typeof value === 'string') {
    if (/^\s*[{[]/.test(value)) {
      try { return describe(JSON.parse(value)); } catch { /* plain text */ }
    }
    return value;
  }
  if (value == null) return '';
  if (Array.isArray(value)) return value.length + (value.length === 1 ? ' item' : ' items');
  if (typeof value !== 'object') return String(value);
  const data = value as Record<string, unknown>;
  const parts = ['summary', 'title', 'message', 'reason', 'path', 'file', 'status', 'query', 'error']
    .map(key => data[key]).filter((v): v is string => typeof v === 'string' && v.length > 0);
  if (parts.length) return parts.join(' · ');
  const count = Object.keys(data).length;
  return count ? count + (count === 1 ? ' parameter' : ' parameters') : '';
}

export function readable(text: string) {
  return text.replace(/\b(emp|task|tsk|dept|dep|prj|proj|msg|thr|ses|act|apr|mtg|wf|ch)_[a-zA-Z0-9-]+\b/g, (_, prefix: string) =>
    ({ emp: 'employee', task: 'task', tsk: 'task', dep: 'department', dept: 'department', prj: 'project', proj: 'project', msg: 'message',
      thr: 'thread', ses: 'session', act: 'turn', apr: 'request', mtg: 'meeting', wf: 'workflow', ch: 'channel' }[prefix] ?? 'item'));
}
