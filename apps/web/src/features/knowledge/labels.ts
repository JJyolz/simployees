import type { KnowledgeKind, KnowledgeScope } from '../../lib/types';

export const KIND_LABEL: Record<KnowledgeKind, string> = {
  policy: 'Policy', instruction: 'Instruction', doc: 'Document', decision: 'Decision', finding: 'Finding',
  meeting_summary: 'Meeting summary', procedure: 'Procedure', lesson: 'Lesson', memory: 'Memory',
};
export const SCOPE_LABEL: Record<KnowledgeScope, string> = { company: 'Company', department: 'Department', project: 'Project', employee: 'Private' };
/** What the CEO can write by hand. */
export const CEO_KINDS: KnowledgeKind[] = ['policy', 'instruction', 'doc', 'procedure', 'lesson'];

/** "meeting:mtg_1" → where it came from, with a link when there is a page for it. */
export function sourceOf(ref: string | null): { label: string; to?: string } | null {
  if (!ref) return null;
  const [type, id] = ref.split(':');
  if (type === 'meeting' && id) return { label: 'From a meeting', to: `/meetings/${id}` };
  if (type === 'task' && id) return { label: 'From a task' };
  return { label: ref };
}
