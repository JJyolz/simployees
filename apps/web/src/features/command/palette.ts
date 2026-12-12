import { create } from 'zustand';
import type { MeetingType } from '@simployees/shared';

/** The command palette's open state, so the top bar button and Ctrl+K open the same dialog. */
export const usePalette = create<{ open: boolean; initial: string; setOpen: (open: boolean, initial?: string) => void }>((set) => ({
  open: false, initial: '', setOpen: (open, initial = '') => set({ open, initial }),
}));

export type Action =
  | { type: 'hire'; name: string; role: string; templateId: string; escalations: string[] }
  | { type: 'create_department'; name: string }
  | { type: 'assign_project_team'; projectName: string; departmentName: string; employeeIds: string[] }
  | { type: 'create_task'; title: string; assigneeName: string }
  | { type: 'open_meeting'; meetingType: MeetingType; title: string; participantIds: string[] }
  | { type: 'stop_all' }
  | { type: 'stop' | 'pause' | 'resume'; employeeId: string; name: string }
  | { type: 'message'; name: string; text: string };

export interface Plan {
  planId: string; actions: Action[]; summary: string; requiresConfirm: boolean; reason?: 'destructive' | 'expensive' | 'permission' | 'hire';
}
export interface PlanError { error: string; suggestions?: string[] }
export interface ExecResult {
  ok: boolean;
  results: { type: string; ok: boolean; message: string; error?: string; open?: { path: string; meetingType: string; title: string; participantIds: string[] } }[];
}

export function describeAction(a: Action): string {
  switch (a.type) {
    case 'hire': return `Hire ${a.name} (${a.role})${a.escalations.length ? ', above the standard access' : ''}`;
    case 'create_department': return `Create the ${a.name} department`;
    case 'assign_project_team': return `Add ${a.employeeIds.length} ${a.departmentName} members to the "${a.projectName}" team`;
    case 'create_task': return `Create the task "${a.title}" for ${a.assigneeName}`;
    case 'open_meeting': return `Open the new-meeting form: ${a.title}`;
    case 'stop_all': return 'Stop every running agent';
    case 'stop': return `Stop ${a.name}`;
    case 'pause': return `Pause ${a.name}`;
    case 'resume': return `Resume ${a.name}`;
    case 'message': return `Message ${a.name}: "${a.text}"`;
  }
}

export function confirmText(plan: Plan): string {
  if (plan.reason === 'destructive') return 'This stops work that is in progress. Stopped work is not resumed automatically.';
  if (plan.reason === 'permission') {
    const why = [...new Set(plan.actions.flatMap((a) => (a.type === 'hire' ? a.escalations : [])))];
    return `This gives new employees more access than the safe default: ${why.join('; ')}.`;
  }
  if (plan.reason === 'hire') return 'Check the name and role, then confirm. Hiring is free: nothing runs until you give them work.';
  return `This creates ${plan.actions.length} employees at once, and each one adds to usage when they work.`;
}
