import { useId, useState } from 'react';
import type { Company } from '@simployees/shared';
import { Button } from '../../components/ui/button';
import { Field, Input, Textarea } from '../../components/ui/field';
import { Panel } from '../../components/ui/panel';
import { toast } from '../../components/ui/toast';
import { errText, useBudgetHint, useOrgWrite } from './useOrgApi';

export function CompanyPanel({ company }: { company: Company }) {
  const id = useId();
  const [draft, setDraft] = useState<{ name?: string; instructions?: string; budget?: string }>({});
  const save = useOrgWrite<unknown, Record<string, unknown>>('PATCH', '/api/company', () => { setDraft({}); toast({ tone: 'ok', title: 'Saved company settings' }); });
  const body: Record<string, unknown> = {};
  if (draft.name !== undefined && draft.name.trim() !== company.name) body.name = draft.name.trim();
  if (draft.instructions !== undefined && draft.instructions !== company.instructions) body.instructions = draft.instructions;
  if (draft.budget !== undefined) {
    const b = draft.budget.trim() === '' ? null : Number(draft.budget);
    if (b !== company.budgetUsd) body.budgetUsd = b;
  }
  const badBudget = draft.budget !== undefined && draft.budget.trim() !== '' && !(Number(draft.budget) >= 0);
  const emptyName = draft.name !== undefined && !draft.name.trim();
  return (
    <Panel title="Company">
      <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); if (Object.keys(body).length && !badBudget && !emptyName) save.mutate(body); }}>
        <Field id={`${id}-n`} label="Company name" error={emptyName ? 'A company needs a name.' : undefined}>
          <Input id={`${id}-n`} value={draft.name ?? company.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
        </Field>
        <Field id={`${id}-i`} label="Company-wide instructions" hint="Every employee gets these in their system prompt.">
          <Textarea id={`${id}-i`} value={draft.instructions ?? company.instructions} onChange={(e) => setDraft({ ...draft, instructions: e.target.value })} />
        </Field>
        <Field id={`${id}-b`} label="Budget (USD)" hint={useBudgetHint()} error={badBudget ? 'Enter zero or more.' : undefined}>
          <Input id={`${id}-b`} inputMode="decimal" value={draft.budget ?? (company.budgetUsd ?? '')} onChange={(e) => setDraft({ ...draft, budget: e.target.value })} />
        </Field>
        {save.isError ? <p role="alert" className="text-small text-danger">{errText(save.error)}</p> : null}
        <div><Button type="submit" variant="primary" disabled={!Object.keys(body).length || badBudget || emptyName || save.isPending}>Save company settings</Button></div>
      </form>
    </Panel>
  );
}
