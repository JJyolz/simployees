import { useId, useRef, useState } from 'react';
import { Download, Upload } from 'lucide-react';
import { Button } from '../../components/ui/button';
import { Field, Select } from '../../components/ui/field';
import { Panel } from '../../components/ui/panel';
import { toast } from '../../components/ui/toast';
import { api } from '../../lib/api';
import { errText, useOrgWrite } from './useOrgApi';

export interface ImportSummary {
  mode: 'merge' | 'replace'; departmentsToAdd: string[]; employeesToAdd: string[]; departmentsArchived: number; employeesArchived: number;
  reportingUpdates: number; needsConfirm: boolean;
  departmentsKept: string[]; employeesKept: string[];
  escalations: { employee: string; ref: string; permissionProfile: string; autonomy: string; reasons: string[] }[];
}

/** What the import would do, with every employee who would get more than standard access listed first. */
export function ImportPreview({ summary, onConfirm, onCancel, busy, error }: {
  summary: ImportSummary; onConfirm: () => void; onCancel: () => void; busy?: boolean; error?: string;
}) {
  const [ack, setAck] = useState(false);
  const esc = summary.escalations;
  return (
    <div className="flex flex-col gap-4 rounded-sm border border-line-strong bg-bg-sunken p-4" aria-label="Import preview" role="group">
      <p className="text-small text-ink-2">
        {summary.mode === 'replace'
          ? `Replace: archives ${summary.departmentsArchived} departments and ${summary.employeesArchived} employees, then adds `
          : 'Merge: adds '}
        {summary.departmentsToAdd.length} departments and {summary.employeesToAdd.length} employees, and changes {summary.reportingUpdates} reporting lines.
      </p>
      {summary.mode === 'merge' && (summary.departmentsKept.length || summary.employeesKept.length) ? (
        <p className="text-small text-ink-2">
          {summary.departmentsKept.length} departments and {summary.employeesKept.length} employees already exist (names match, ignoring case).
          They keep their own settings; the file's values for them are ignored.
        </p>
      ) : null}
      {esc.length ? (
        <div className="flex flex-col gap-2">
          <p className="text-small font-medium text-ink">These {esc.length === 1 ? 'employee gets' : 'employees get'} more than standard access</p>
          <ul aria-label="Access escalations" className="flex flex-col gap-1">
            {esc.map((e) => (
              <li key={e.ref} className="rounded-sm border border-[rgb(242_109_109/0.35)] bg-danger-soft px-3 py-2 text-small text-ink">
                <span className="font-medium">{e.ref}</span>: {e.reasons.join(', ')}
              </li>
            ))}
          </ul>
          <label className="flex items-center gap-2 text-small text-ink-2">
            <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} className="size-4 accent-[var(--action)]" />
            I have read this list and want these permissions.
          </label>
        </div>
      ) : <p className="text-small text-ink-2">No one gets more than standard access.</p>}
      {error ? <p role="alert" className="text-small text-danger">{error}</p> : null}
      <div className="flex justify-end gap-2">
        <Button onClick={onCancel}>Cancel</Button>
        <Button variant="primary" disabled={busy || (esc.length > 0 && !ack)} onClick={onConfirm}>Import organization</Button>
      </div>
    </div>
  );
}

export function ExportImportPanel() {
  const id = useId();
  const file = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<'merge' | 'replace'>('merge');
  const [org, setOrg] = useState<unknown>(null);
  const [summary, setSummary] = useState<ImportSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const preview = useOrgWrite<ImportSummary, { mode: string; org: unknown }>('POST', '/api/org/import/preview', setSummary);
  const run = useOrgWrite<ImportSummary, { mode: string; org: unknown; confirm: boolean }>('POST', '/api/org/import', () => {
    toast({ tone: 'ok', title: 'Organization imported' });
    setOrg(null); setSummary(null);
  });

  const download = async () => {
    try {
      const data = await api<unknown>('GET', '/api/org/export');
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      const a = Object.assign(document.createElement('a'), { href: url, download: 'simployees-organization.json' });
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) { setError(errText(e)); }
  };
  const choose = async (f: File | undefined) => {
    setError(null); setSummary(null);
    if (!f) return;
    try {
      const parsed: unknown = JSON.parse(await f.text());
      setOrg(parsed);
      preview.mutate({ mode, org: parsed });
    } catch { setOrg(null); setError('That file is not valid JSON.'); }
  };

  return (
    <Panel title="Export and import">
      <div className="flex flex-col gap-4">
        <p className="text-small text-ink-2">The export holds the company, departments, employees and reporting lines. No ids, secrets, sessions or message history.</p>
        <div><Button onClick={() => void download()}><Download className="size-4" aria-hidden />Export organization</Button></div>
        <Field id={id} label="Import mode" hint={mode === 'replace' ? 'Replace archives every current department and employee. It is refused while work is running.' : 'Merge adds missing departments and employees by name and updates reporting lines.'}>
          <Select id={id} value={mode} onChange={(e) => { setMode(e.target.value as 'merge' | 'replace'); setSummary(null); if (org) preview.mutate({ mode: e.target.value, org }); }}>
            <option value="merge">Merge into the current company</option>
            <option value="replace">Replace the current company</option>
          </Select>
        </Field>
        <div>
          <input ref={file} type="file" accept="application/json,.json" className="sr-only" aria-label="Organization file" onChange={(e) => void choose(e.target.files?.[0])} />
          <Button onClick={() => file.current?.click()}><Upload className="size-4" aria-hidden />Choose a file to import</Button>
        </div>
        {error ? <p role="alert" className="text-small text-danger">{error}</p> : null}
        {preview.isError ? <p role="alert" className="text-small text-danger">{errText(preview.error)}</p> : null}
        {summary ? (
          <ImportPreview summary={summary} busy={run.isPending} error={run.isError ? errText(run.error) : undefined}
            onCancel={() => { setSummary(null); setOrg(null); }} onConfirm={() => run.mutate({ mode, org, confirm: true })} />
        ) : null}
      </div>
    </Panel>
  );
}
