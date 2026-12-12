import { useState } from 'react';
import { Network } from 'lucide-react';
import { PageHeader } from '../../components/PageHeader';
import { Select } from '../../components/ui/field';
import { EmptyState } from '../../components/ui/empty-state';
import { Panel } from '../../components/ui/panel';
import { cn } from '../../lib/cn';
import { useEmployees, useOrgData } from '../../lib/queries';
import type { EmployeeView } from '../../lib/types';
import { CompanyPanel } from './CompanyPanel';
import { DepartmentsPanel } from './DepartmentsPanel';
import { ExportImportPanel } from './ExportImportPanel';
import { OrgChart } from './OrgChart';
import { ReparentDialog } from './ReparentDialog';

function ModeToggle({ mode, onChange }: { mode: 'hierarchical' | 'flat'; onChange: (m: 'hierarchical' | 'flat') => void }) {
  return (
    <div role="group" aria-label="Chart layout" className="inline-flex rounded-sm border border-line-strong p-0.5">
      {(['hierarchical', 'flat'] as const).map((m) => (
        <button key={m} type="button" aria-pressed={mode === m} onClick={() => onChange(m)}
          className={cn('btn h-8 rounded-sm px-3 text-small', mode === m ? 'bg-surface-2 text-ink' : 'text-ink-2 hover:text-ink')}>
          {m === 'hierarchical' ? 'Hierarchical' : 'Flat'}
        </button>
      ))}
    </div>
  );
}

/** The keyboard and screen-reader way to change a reporting line (the chart's drag is mouse only). */
function ReportingLines({ employees }: { employees: EmployeeView[] }) {
  const [pending, setPending] = useState<{ employee: EmployeeView; manager: EmployeeView | null } | null>(null);
  return (
    <details className="mt-4">
      <summary className="cursor-pointer text-small text-ink-2">Reporting lines as a list</summary>
      <ul aria-label="Reporting lines" className="mt-3 grid gap-2 sm:grid-cols-2">
        {employees.map((e) => (
          <li key={e.id} className="flex items-center justify-between gap-3">
            <span className="truncate text-small text-ink">{e.name}</span>
            <div className="w-48">
              <Select aria-label={`${e.name} reports to`} value={e.managerId ?? ''}
                onChange={(ev) => setPending({ employee: e, manager: employees.find((m) => m.id === ev.target.value) ?? null })}>
                <option value="">The CEO</option>
                {employees.filter((m) => m.id !== e.id).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </Select>
            </div>
          </li>
        ))}
      </ul>
      <ReparentDialog employee={pending?.employee ?? null} manager={pending?.manager ?? null} onClose={() => setPending(null)} />
    </details>
  );
}

export function OrgPage() {
  const employees = useEmployees();
  const { company, departments } = useOrgData();
  const [mode, setMode] = useState<'hierarchical' | 'flat'>('hierarchical');
  const list = employees.data ?? [];
  return (
    <div className="mx-auto max-w-[1200px] px-4 py-6 min-[900px]:px-8 min-[900px]:py-10">
      <PageHeader title="Organization" lead="Departments, reporting lines and company rules. Managers delegate work; they never hire or gain permissions." />
      <div className="flex flex-col gap-6">
        <Panel title="Org chart" actions={<ModeToggle mode={mode} onChange={setMode} />}>
          {employees.isError ? <p role="alert" className="text-small text-danger">Could not load employees.</p>
            : list.length === 0 && !employees.isLoading ? (
              <EmptyState icon={Network} title="No one to chart yet">Hire an agent and they appear here under you, the CEO.</EmptyState>
            ) : (
              <>
                <p className="mb-3 text-small text-muted">
                  {mode === 'hierarchical' ? 'Drag one person onto another to change who they report to.' : 'One column per department. Drag a person onto another to change who they report to.'}
                </p>
                <OrgChart employees={list} departments={departments} mode={mode} />
                <ReportingLines employees={list} />
              </>
            )}
        </Panel>
        <div className="grid items-start gap-6 lg:grid-cols-2">
          <DepartmentsPanel departments={departments} employees={list} />
          <div className="flex flex-col gap-6">
            {company ? <CompanyPanel key={company.name + company.instructions + company.budgetUsd} company={company} /> : null}
            <ExportImportPanel />
          </div>
        </div>
      </div>
    </div>
  );
}
