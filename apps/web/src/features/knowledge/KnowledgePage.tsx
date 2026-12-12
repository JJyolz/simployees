import { SimulatedBadge } from '../../components/SimulatedBadge';
import { useDeferredValue, useState } from 'react';
import { BookOpen, Plus, Search } from 'lucide-react';
import { PageHeader } from '../../components/PageHeader';
import { Button } from '../../components/ui/button';
import { Chip } from '../../components/ui/chip';
import { EmptyState } from '../../components/ui/empty-state';
import { Input, Select } from '../../components/ui/field';
import { useEmployees, useOrgData } from '../../lib/queries';
import type { KnowledgeKind, KnowledgeScope, KnowledgeView } from '../../lib/types';
import { EntryDialog, useProjects } from './EntryDialog';
import { EntryView, WrittenBy } from './EntryView';
import { KIND_LABEL, SCOPE_LABEL, sourceOf } from './labels';
import { useKnowledge } from './useKnowledge';

const SNIPPET = 160;

function Row({ k, onOpen }: { k: KnowledgeView; onOpen: () => void }) {
  const src = sourceOf(k.sourceRef);
  return (
    <li>
      <button type="button" onClick={onOpen} className="flex w-full flex-col gap-1 border-b border-line px-5 py-3 text-left transition-colors duration-150 last:border-b-0 hover:bg-surface-2">
        <span className="flex flex-wrap items-center gap-2">
          <span className="truncate text-body font-medium text-ink">{k.title}</span>
          {k.simulated ? <SimulatedBadge /> : null}
          <Chip>{KIND_LABEL[k.kind]}</Chip><Chip>{SCOPE_LABEL[k.scope]}</Chip>
          {src ? <Chip tone="working">{src.label}</Chip> : null}
        </span>
        <span className="truncate text-small text-ink-2">{k.body.length > SNIPPET ? `${k.body.slice(0, SNIPPET)}…` : k.body}</span>
        <span className="text-label text-muted"><WrittenBy entry={k} /> · version {k.version}</span>
      </button>
    </li>
  );
}

export function KnowledgePage() {
  const [q, setQ] = useState('');
  const [scope, setScope] = useState<KnowledgeScope | ''>('');
  const [kind, setKind] = useState<KnowledgeKind | ''>('');
  const [target, setTarget] = useState('');
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const { departments } = useOrgData();
  const projects = useProjects().data ?? [];
  const employees = useEmployees().data ?? [];
  const search = useDeferredValue(q.trim());
  const targets = scope === 'department' ? departments : scope === 'project' ? projects : scope === 'employee' ? employees : [];
  const key = scope === 'department' ? 'departmentId' : scope === 'project' ? 'projectId' : 'employeeId';
  const list = useKnowledge({ q: search, scope, kind, ...(target ? { [key]: target } : {}) });
  const entries = list.data ?? [];
  const open = entries.find((k) => k.id === openId);

  return (
    <div className="mx-auto max-w-[1200px] px-4 py-6 min-[900px]:px-8 min-[900px]:py-10">
      <PageHeader title="Knowledge" lead="What the company knows: policies, documents, decisions and meeting summaries, plus each employee's private memory. Employees search it and are given the best matches for their work."
        actions={<Button variant="primary" onClick={() => setCreating(true)}><Plus aria-hidden className="size-4" />New entry</Button>} />
      <div role="search" className="mb-5 grid grid-cols-[minmax(0,1fr)_160px_180px_200px] gap-3">
        <div className="relative">
          <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
          <Input aria-label="Search knowledge" placeholder="Search titles, text and tags" value={q} onChange={(e) => setQ(e.target.value)} className="pl-9" />
        </div>
        <Select aria-label="Scope" value={scope} onChange={(e) => { setScope(e.target.value as KnowledgeScope | ''); setTarget(''); }}>
          <option value="">All scopes</option>
          {(Object.keys(SCOPE_LABEL) as KnowledgeScope[]).map((s) => <option key={s} value={s}>{SCOPE_LABEL[s]}</option>)}
        </Select>
        <Select aria-label="Kind" value={kind} onChange={(e) => setKind(e.target.value as KnowledgeKind | '')}>
          <option value="">All kinds</option>
          {(Object.keys(KIND_LABEL) as KnowledgeKind[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
        </Select>
        <Select aria-label="Which one" value={target} onChange={(e) => setTarget(e.target.value)} disabled={!targets.length}>
          <option value="">{scope === 'department' ? 'Any department' : scope === 'project' ? 'Any project' : scope === 'employee' ? 'Any employee' : 'Choose a scope first'}</option>
          {targets.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </Select>
      </div>
      {entries.length ? (
        <section className="rounded-md border border-line bg-surface"><ul aria-label="Knowledge entries">{entries.map((k) => <Row key={k.id} k={k} onOpen={() => setOpenId(k.id)} />)}</ul></section>
      ) : list.isLoading ? null : (
        <EmptyState icon={BookOpen} title={search || scope || kind ? 'Nothing matches' : 'No knowledge yet'}
          action={search || scope || kind ? undefined : <Button onClick={() => setCreating(true)}>New entry</Button>}>
          {search || scope || kind ? 'Try other words or clear a filter.' : 'Write a policy or document, or let meetings and employees add to it as they work.'}
        </EmptyState>
      )}
      {creating ? <EntryDialog open onOpenChange={setCreating} /> : null}
      {open ? <EntryView key={open.id + open.version} entry={open} onClose={() => setOpenId(null)} /> : null}
    </div>
  );
}
