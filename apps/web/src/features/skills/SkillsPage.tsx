import { useState } from 'react';
import { FileUp, Plus, ShieldAlert, Sparkles } from 'lucide-react';
import { PageHeader } from '../../components/PageHeader';
import { Button } from '../../components/ui/button';
import { Chip } from '../../components/ui/chip';
import { EmptyState } from '../../components/ui/empty-state';
import { toast } from '../../components/ui/toast';
import { useEmployees, useOrgData } from '../../lib/queries';
import type { SkillView } from '../../lib/types';
import { McpPanel } from './McpPanel';
import { AssignSkillDialog, errText, ImportSkillDialog, SkillDialog } from './SkillDialogs';
import { useSkillMutations, useSkills } from './useSkills';

const needsReview = (s: SkillView) => s.untrusted && !s.reviewedAt;

/** Shown on an imported skill until the CEO marks it reviewed. */
function UntrustedBanner({ skill, onReview, busy }: { skill: SkillView; onReview: () => void; busy: boolean }) {
  return (
    <div role="alert" className="flex items-start justify-between gap-4 rounded-sm border border-[var(--act-awaiting-approval)] bg-bg-sunken px-3 py-2.5">
      <p className="flex gap-2 text-small text-ink">
        <ShieldAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-[var(--act-awaiting-approval)]" />
        <span><strong className="font-medium">Untrusted content — review before assigning.</strong> {skill.name} was imported. Read its instructions;
          commands in it are never run by Simployees, but an employee could be told to try them.</span>
      </p>
      <Button size="sm" onClick={onReview} disabled={busy}>Mark reviewed</Button>
    </div>
  );
}

function SkillRow({ skill, names }: { skill: SkillView; names: (ids: string[] | undefined, kind: 'e' | 'd') => string }) {
  const [dlg, setDlg] = useState<'edit' | 'assign' | null>(null);
  const [open, setOpen] = useState(false);
  const { update, review, remove } = useSkillMutations();
  const who = [names(skill.employeeIds, 'e'), names(skill.departmentIds, 'd')].filter(Boolean).join(' · ');
  const fail = (e: unknown) => toast({ tone: 'error', title: 'That did not work', detail: errText(e) });
  return (
    <li className="flex flex-col gap-3 border-b border-line px-5 py-4 last:border-b-0">
      <div className="flex items-start justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-1">
          <span className="flex flex-wrap items-center gap-2">
            <span className="text-body font-medium text-ink">{skill.name}</span>
            <Chip>v{skill.version}</Chip>
            <Chip>{skill.source === 'imported' ? 'Imported' : 'Created here'}</Chip>
            {skill.untrusted && skill.reviewedAt ? <Chip tone="good">Reviewed</Chip> : null}
            {skill.enabled ? null : <Chip tone="bad">Disabled</Chip>}
          </span>
          {skill.description ? <span className="text-small text-ink-2">{skill.description}</span> : null}
          <span className="text-label text-muted">{who ? `Assigned to ${who}` : 'Not assigned'}</span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button size="sm" variant="quiet" onClick={() => setOpen((o) => !o)} aria-expanded={open}>{open ? 'Hide' : 'Read'}</Button>
          <Button size="sm" variant="quiet" onClick={() => setDlg('assign')} disabled={needsReview(skill)} title={needsReview(skill) ? 'Review it first' : undefined}
            aria-label={`Assign ${skill.name}`}>Assign</Button>
          <Button size="sm" variant="quiet" onClick={() => update.mutate({ id: skill.id, enabled: !skill.enabled }, { onError: fail })}>{skill.enabled ? 'Disable' : 'Enable'}</Button>
          <Button size="sm" variant="quiet" onClick={() => setDlg('edit')}>Edit</Button>
          <Button size="sm" variant="quiet" aria-label={`Delete ${skill.name}`}
            onClick={() => { if (confirm(`Delete ${skill.name}? Everyone who has it loses it.`)) remove.mutate(skill.id, { onError: fail }); }}>Delete</Button>
        </div>
      </div>
      {needsReview(skill) ? <UntrustedBanner skill={skill} busy={review.isPending}
        onReview={() => review.mutate(skill.id, { onSuccess: () => toast({ tone: 'ok', title: `${skill.name} marked reviewed` }), onError: fail })} /> : null}
      {open ? <pre aria-label={`${skill.name} instructions`} className="max-h-72 overflow-auto whitespace-pre-wrap rounded-sm border border-line bg-bg-sunken p-3 font-mono text-label text-ink-2">{skill.instructions}</pre> : null}
      {dlg === 'edit' ? <SkillDialog skill={skill} open onOpenChange={(o) => { if (!o) setDlg(null); }} /> : null}
      {dlg === 'assign' ? <AssignSkillDialog skill={skill} open onOpenChange={(o) => { if (!o) setDlg(null); }} /> : null}
    </li>
  );
}

export function SkillsPage() {
  const skills = useSkills();
  const employees = useEmployees().data ?? [];
  const { departments } = useOrgData();
  const [dlg, setDlg] = useState<'import' | 'new' | null>(null);
  const empName = new Map(employees.map((e) => [e.id, e.name]));
  const depName = new Map(departments.map((d) => [d.id, d.name]));
  const names = (ids: string[] | undefined, kind: 'e' | 'd') =>
    (ids ?? []).map((id) => (kind === 'e' ? empName.get(id) : depName.get(id) ? `${depName.get(id)} (department)` : undefined) ?? id).join(', ');
  const list = skills.data ?? [];

  return (
    <div className="mx-auto max-w-[1200px] px-4 py-6 min-[900px]:px-8 min-[900px]:py-10">
      <PageHeader title="Skills" lead="Reusable instructions you give to employees or whole departments, and the MCP servers Claude employees will be able to use."
        actions={(
          <div className="flex gap-2">
            <Button onClick={() => setDlg('import')}><FileUp className="size-4" aria-hidden />Import SKILL.md</Button>
            <Button onClick={() => setDlg('new')}><Plus className="size-4" aria-hidden />New skill</Button>
          </div>
        )} />
      <div className="flex flex-col gap-8">
        {list.length ? (
          <section aria-label="Skill library" className="rounded-md border border-line bg-surface">
            <ul aria-label="Skills">{list.map((s) => <SkillRow key={s.id} skill={s} names={names} />)}</ul>
          </section>
        ) : skills.isLoading ? null : (
          <EmptyState icon={Sparkles} title="No skills yet" action={<Button onClick={() => setDlg('new')}>New skill</Button>}>
            Write one, or import a SKILL.md. Imported skills are kept as text and must be reviewed before anyone gets them.
          </EmptyState>
        )}
        <McpPanel />
      </div>
      <ImportSkillDialog open={dlg === 'import'} onOpenChange={(o) => setDlg(o ? 'import' : null)} />
      {dlg === 'new' ? <SkillDialog open onOpenChange={(o) => setDlg(o ? 'new' : null)} /> : null}
    </div>
  );
}
