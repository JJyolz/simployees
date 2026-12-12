import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';

export interface WizardState { show: boolean; step: number; done: boolean }
export const wizardKey = ['wizard'] as const;

export const useWizard = () => useQuery({ queryKey: wizardKey, queryFn: () => api<WizardState>('GET', '/api/wizard') });

/** Saves the wizard's progress on the server, so a reload resumes at the same step. */
export function useWizardProgress() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { step?: number; done?: boolean }) => api<WizardState>('POST', '/api/wizard', body),
    onSuccess: (w) => qc.setQueryData(wizardKey, w),
  });
}
