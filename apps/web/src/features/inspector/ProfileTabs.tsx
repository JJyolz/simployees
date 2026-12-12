import { useContext } from 'react';
import { ServerContracts } from '../../lib/contracts';
import { useQuery } from '@tanstack/react-query';
import type { Autonomy } from '@simployees/shared';
import { api } from '../../lib/api';
import type { EmployeeView, PermissionsView, ProviderInfo } from '../../lib/types';
import { ProviderBadge } from '../../components/ProviderBadge';
import { Chip } from '../../components/ui/chip';
import { useEmployeeMcp, useEmployeeSkills } from '../skills/useSkills';
import { MCP_RUNTIMES } from '../studio/studio';
import { Empty, KIND_HELP, KIND_LABEL, Row, time } from './ui';

export function ProfileTab({ employee, provider }: { employee: EmployeeView; provider: ProviderInfo | undefined }) {
  const monthly = useContext(ServerContracts).monthlyBudgets;
  const skills = useEmployeeSkills(employee.id).data;
  const mcp = useEmployeeMcp(employee.id).data ?? [];
  return (
    <dl aria-label="Profile">
      <Row label="Name">{employee.name}</Row>
      <Row label="Title">{employee.title || <span className="text-muted">None</span>}</Row>
      <Row label="Role"><span className="whitespace-pre-wrap">{employee.role}</span></Row>
      <Row label="Department">{employee.departmentName ?? 'Unassigned'}</Row>
      <Row label="Runtime"><ProviderBadge provider={employee.provider} model={employee.model} /></Row>
      <Row label="Status">{employee.status}</Row>
      <Row label="Open task limit">{employee.maxOpenTasks}</Row>
      <Row label="Budget">{employee.budgetUsd === null ? 'No budget set' : `$${employee.budgetUsd} ${monthly ? 'per UTC month' : 'per Claude turn attempt'}`}</Row>
      <Row label="Usage reporting">
        {provider ? `${provider.label} reports usage as ${KIND_LABEL[provider.capabilities.usage].toLowerCase()}. ${KIND_HELP[provider.capabilities.usage]}` : 'Not known right now.'}
      </Row>
      <Row label="Instructions">
        {employee.instructions ? <span className="whitespace-pre-wrap">{employee.instructions}</span> : <span className="text-muted">None set.</span>}
      </Row>
      <Row label="Skills">
        {skills?.effective.length ? skills.effective.map((s) => s.name).join(', ') : <span className="text-muted">None.</span>}
      </Row>
      <Row label="MCP servers">
        {MCP_RUNTIMES.includes(employee.provider) ? (mcp.length ? mcp.map((m) => m.name).join(', ') : <span className="text-muted">None.</span>)
          : <span className="text-ink-2">MCP not supported by this runtime{mcp.length ? ` (${mcp.length} assigned, kept for later)` : ''}.</span>}
      </Row>
      <Row label="Memory">{employee.memoryEnabled ? 'On' : 'Off: no private memory'}</Row>
      <Row label="Hired">{time(employee.createdAt)}</Row>
    </dl>
  );
}

const RISK_LABEL: Record<string, string> = {
  safe: 'Read and look things up', message: 'Message colleagues', write: 'Write or edit files', exec: 'Run commands', network: 'Use the network',
};
const WORD = { allow: 'Allowed', ask: 'Asks you first', deny: 'Denied' } as const;
const AUTONOMY: Record<Autonomy, string> = {
  manual: 'Manual: never woken by messages; only runs when you start it.',
  assisted: 'Assisted: woken by messages and tasks; every write and command needs your approval.',
  autonomous: 'Autonomous: woken by messages and tasks; the permission profile decides what needs approval.',
};

/** The decisions come from the server (the same evaluate() the tool host uses); nothing is worked out here. */
export function PermissionsTab({ employee }: { employee: EmployeeView }) {
  const q = useQuery({
    queryKey: ['permissions', employee.id, employee.permissionProfile, employee.autonomy, employee.updatedAt],
    queryFn: () => api<PermissionsView>('GET', `/api/employees/${employee.id}/permissions`),
  });
  return (
    <div className="flex flex-col gap-5">
      <p className="text-small text-ink-2">
        Profile <Chip className="mx-1">{employee.permissionProfile}</Chip>. {AUTONOMY[employee.autonomy]}
      </p>
      {q.isLoading ? <Empty>Loading…</Empty> : q.isError ? <p role="alert" className="text-small text-danger">Could not load permissions.</p> : (
        <ul aria-label="What this employee may do" className="flex flex-col">
          {Object.entries(q.data!.decisions).map(([risk, d]) => (
            <li key={risk} className="flex items-center justify-between gap-4 border-b border-line py-2.5 text-small last:border-b-0">
              <span className="text-ink">{RISK_LABEL[risk] ?? risk}</span>
              <span className={d === 'deny' ? 'text-danger' : d === 'ask' ? 'text-ink-2' : 'text-ink'}>{WORD[d]}</span>
            </li>
          ))}
        </ul>
      )}
      <Empty>Agents can never hire, change permissions, merge, push or delete. Tools are checked on the server, not by the model.</Empty>
    </div>
  );
}
