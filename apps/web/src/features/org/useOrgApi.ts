import { useContext } from 'react';
import { ServerContracts } from '../../lib/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../lib/api';
import { keys } from '../../lib/queries';

export const errText = (e: unknown) => (e instanceof ApiError ? e.message : e instanceof Error ? e.message : String(e));

/** A write to the org API; on success department and employee queries are read again. */
export function useOrgWrite<T = unknown, B = unknown>(method: 'POST' | 'PATCH', path: string | ((b: B) => string), onDone?: (r: T) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: B) => api<T>(method, typeof path === 'function' ? path(body) : path, body),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: keys.employees });
      void qc.invalidateQueries({ queryKey: keys.bootstrap });
      onDone?.(r);
    },
  });
}

export const useBudgetHint = () => useContext(ServerContracts).monthlyBudgets
  ? 'Paid company, department and employee budgets reset each UTC month. Task budgets cover the task lifetime. Running turns reserve funds. Provider caps are estimates.'
  : "Tracking only: shown, never enforced. Claude spend is capped per turn attempt by an employee's or a task's budget; local models cost nothing.";
