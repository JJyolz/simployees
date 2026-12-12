import { useId, useState, type FormEvent } from 'react';
import { Button } from '../../components/ui/button';
import { Dialog, DialogContent } from '../../components/ui/dialog';
import { Field, Input, Select, Textarea } from '../../components/ui/field';
import { ApiError, api } from '../../lib/api';
import { useQuery } from '@tanstack/react-query';
import { useOrgData } from '../../lib/queries';
import type { KnowledgeKind, KnowledgeScope, KnowledgeView } from '../../lib/types';
import { CEO_KINDS, KIND_LABEL, SCOPE_LABEL } from './labels';
import { useKnowledgeMutations } from './useKnowledge';

export const useProjects = () => useQuery({ queryKey: ['projects'], queryFn: () => api<{ id: string; name: string }[]>('GET', '/api/projects') });

/** Create a new entry, or edit the title, text and tags of an existing one (kind and place are fixed once written). */
export function EntryDialog({ entry, open, onOpenChange }: { entry?: KnowledgeView; open: boolean; onOpenChange: (open: boolean) => void }) {
  const id = useId();
  const { departments } = useOrgData();
  const projects = useProjects().data ?? [];
  const { create, update } = useKnowledgeMutations();
  const [kind, setKind] = useState<KnowledgeKind>(entry?.kind ?? 'policy');
  const [scope, setScope] = useState<KnowledgeScope>(entry?.scope ?? 'company');
  const [scopeId, setScopeId] = useState(entry?.scopeId ?? '');
  const [title, setTitle] = useState(entry?.title ?? '');
  const [body, setBody] = useState(entry?.body ?? '');
  const [tags, setTags] = useState(entry?.tags ?? '');
  const [error, setError] = useState<string | null>(null);
  const targets = scope === 'department' ? departments.filter((d) => !d.archivedAt) : scope === 'project' ? projects : [];
  const ready = title.trim() && body.trim() && (scope === 'company' || scopeId);
  const pending = create.isPending || update.isPending;
  const fail = (e: unknown) => setError(e instanceof ApiError ? e.message : String(e));

  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    if (!ready || pending) return;
    const text = { title: title.trim(), body: body.trim(), tags: tags.trim() };
    const ok = () => { setError(null); onOpenChange(false); };
    if (entry) update.mutate({ id: entry.id, ...text }, { onSuccess: ok, onError: fail });
    else create.mutate({ ...text, kind, scope, scopeId: scope === 'company' ? null : scopeId }, { onSuccess: ok, onError: fail });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg" title={entry ? 'Edit entry' : 'New entry'}
        description={entry ? `Saving keeps the current text as version ${entry.version}.` : 'Employees find this when it matches their work; they cannot change it.'}>
        <form onSubmit={submit} className="flex flex-col gap-5" noValidate>
          {entry ? null : (
            <div className="grid grid-cols-3 gap-4">
              <Field id={`${id}-kind`} label="Kind">
                <Select id={`${id}-kind`} value={kind} onChange={(e) => setKind(e.target.value as KnowledgeKind)}>
                  {CEO_KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
                </Select>
              </Field>
              <Field id={`${id}-scope`} label="Visible to">
                <Select id={`${id}-scope`} value={scope} onChange={(e) => { setScope(e.target.value as KnowledgeScope); setScopeId(''); }}>
                  {(['company', 'department', 'project'] as const).map((s) => <option key={s} value={s}>{s === 'company' ? 'Everyone' : `One ${s}`}</option>)}
                </Select>
              </Field>
              {scope !== 'company' ? (
                <Field id={`${id}-target`} label={SCOPE_LABEL[scope]}>
                  <Select id={`${id}-target`} value={scopeId} onChange={(e) => setScopeId(e.target.value)}>
                    <option value="">Choose…</option>
                    {targets.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </Select>
                </Field>
              ) : null}
            </div>
          )}
          <Field id={`${id}-title`} label="Title">
            <Input id={`${id}-title`} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} autoComplete="off" />
          </Field>
          <Field id={`${id}-body`} label="Text">
            <Textarea id={`${id}-body`} value={body} onChange={(e) => setBody(e.target.value)} maxLength={50000} className="min-h-48" />
          </Field>
          <Field id={`${id}-tags`} label="Tags" hint="Optional words that help the search find it.">
            <Input id={`${id}-tags`} value={tags} onChange={(e) => setTags(e.target.value)} maxLength={300} autoComplete="off" aria-describedby={`${id}-tags-hint`} />
          </Field>
          {error ? <p role="alert" className="rounded-sm border border-[rgb(242_109_109/0.35)] bg-danger-soft px-3 py-2 text-small text-danger">{error}</p> : null}
          <div className="flex justify-end border-t border-line pt-5">
            <Button type="submit" variant="primary" disabled={!ready || pending}>{pending ? 'Saving…' : entry ? 'Save changes' : 'Create entry'}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
