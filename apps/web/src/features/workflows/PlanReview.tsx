import { pipelineSteps, type WorkflowDefinition } from '@simployees/shared';
import type { EmployeeView, SkillView } from '../../lib/types';
import { useSkills } from '../skills/useSkills';
import { useEmployees, useNames } from '../../lib/queries';

// Match the local catalogue only. Never execute or auto-assign imported instructions.
export function skillSuggestions(d: WorkflowDefinition, skills: SkillView[], employees: EmployeeView[]) {
  const terms = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []);
  const steps = pipelineSteps(d);
  return skills.flatMap(skill => {
    if (!skill.enabled || (skill.untrusted && !skill.reviewedAt)) return [];
    const words = [...terms(skill.name)].filter(w => !['the','for','and','with','from','this','your','task','work','skill'].includes(w));
    if (!words.length) return [];
    const people = employees.filter(e => {
      const roles = d.roles.filter(r => r.employeeId === e.id);
      if (!roles.length || skill.employeeIds?.includes(e.id) || (e.departmentId && skill.departmentIds?.includes(e.departmentId))) return false;
      const context = terms([d.objective, ...d.acceptanceCriteria,
        ...steps.filter(s => roles.some(r => r.key === s.roleKey)).map(s => s.instruction)].join(' '));
      return words.filter(w => context.has(w)).length >= Math.min(words.length, 2);
    });
    return people.length ? [{ skill, people }] : [];
  }).slice(0, 3);
}

export function PlanReview({ definition: d, project }: { definition: WorkflowDefinition; project?: string }) {
  const name = useNames();
  const skills = useSkills();
  const suggestions = skillSuggestions(d, skills.data ?? [], useEmployees().data ?? []);
  const owner = (role: string) => name(d.roles.find(r => r.key === role)?.employeeId);
  const steps = pipelineSteps(d);
  return <section aria-label="Dispatch summary" className="space-y-4 break-words text-small">
    <div className="rounded-md border border-line bg-bg-sunken p-4">
      <p className="mb-2 text-label text-action">{project ?? 'Company-wide'} · {d.limits.maxMessages} messages and turns · {d.limits.timeoutMs / 60000} minutes</p>
      <p className="whitespace-pre-wrap text-h3">{d.objective}</p>
    </div>
    {d.mode === 'team' ? <>
      <p><strong>{owner('manager')}</strong> will break down the work after dispatch. You approve the manager’s result.</p>
      <p>Team · {d.roles.filter(r => r.key !== 'manager').map(r => name(r.employeeId)).join(', ')}</p>
    </> : <ol className="space-y-2">{steps.map((step, i) =>
      <li key={step.key} className="rounded-md border border-line p-3">
        <div className="flex flex-wrap justify-between gap-2"><strong>{i + 1}. {step.title || step.key}</strong><span className="text-action">{owner(step.roleKey)}</span></div>
        <p className="my-1 whitespace-pre-wrap">{step.instruction}</p>
        <p className="text-label text-muted">{step.dependsOn?.length ? 'After ' + step.dependsOn.map(k => {
          const source = steps.find(s => s.key === k)!;
          return (source.title || k) + ' · ' + owner(source.roleKey);
        }).join(', ') : 'Ready at dispatch'}</p>
        {!!step.requiredEvidence?.length && <p>Evidence · {step.requiredEvidence.join(', ').replaceAll('_',' ')}</p>}
        {step.acceptanceCriteria?.map((c,n) => <p key={n}>• {c}</p>)}
      </li>)}</ol>}
    <div><strong>Acceptance criteria</strong>{d.acceptanceCriteria.map((c,i) => <p key={i}>• {c}</p>)}</div>
    {!!suggestions.length && <section className="rounded-md border border-line p-3">
      <strong>Suggested skills</strong>
      {suggestions.map(({skill, people}) => <p key={skill.id}>{skill.name} · {people.map(e => e.name).join(', ')}</p>)}
      <p className="text-label text-muted">Matched by name to the objective or step instructions. Review in Skills before assigning. Dispatch leaves permissions unchanged.</p>
    </section>}
    <p className="text-ink-2">Dispatch starts a supervised run. Check progress and pause or cancel in Workflows. A message limit does not cap spending.</p>
  </section>;
}
