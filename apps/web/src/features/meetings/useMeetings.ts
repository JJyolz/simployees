import type { MeetingType } from '@simployees/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { keys } from '../../lib/queries';
import type { MeetingDetailView, MeetingView, TaskView } from '../../lib/types';

export const meetingKeys = {
  all: ['meetings'] as const,
  list: ['meetings', 'list'] as const,
  one: (id: string) => ['meetings', 'one', id] as const,
};

export const useMeetings = () => useQuery({ queryKey: meetingKeys.list, queryFn: () => api<MeetingView[]>('GET', '/api/meetings') });
export const useMeeting = (id: string | undefined) =>
  useQuery({ queryKey: meetingKeys.one(id ?? ''), enabled: !!id, queryFn: () => api<MeetingDetailView>('GET', `/api/meetings/${id}`) });

export interface NewMeetingInput {
  title: string; type: MeetingType; objective: string; participantIds: string[]; departmentIds: string[]; rounds: number; chairId?: string;
}
export function useCreateMeeting(onDone: (m: MeetingView) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: NewMeetingInput) => api<MeetingView>('POST', '/api/meetings', input),
    onSuccess: (m) => { void qc.invalidateQueries({ queryKey: meetingKeys.all }); onDone(m); },
  });
}

export type MeetingAction = 'start' | 'pause' | 'resume' | 'end' | 'decide';
/** A control or the CEO's words; the socket brings the turns that follow. */
export function useMeetingAction(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (a: { action: MeetingAction } | { action: 'say'; text: string }) =>
      api<MeetingView>('POST', `/api/meetings/${id}/${a.action}`, a.action === 'say' ? { text: a.text } : undefined),
    onSuccess: () => void qc.invalidateQueries({ queryKey: meetingKeys.all }),
  });
}

export function useActionItemToTask(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (index: number) => api<{ task: TaskView; meeting: MeetingView }>('POST', `/api/meetings/${id}/action-items/${index}/to-task`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: meetingKeys.all });
      void qc.invalidateQueries({ queryKey: keys.tasks });
    },
  });
}
