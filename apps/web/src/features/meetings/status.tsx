import type { MeetingStatus } from '@simployees/shared';
import { SIMULATED_PROVIDERS } from '../../components/SimulatedBadge';
import { Chip, type ChipTone } from '../../components/ui/chip';
import { useEmployees } from '../../lib/queries';
import type { MeetingView } from '../../lib/types';

export const STATUS_LABEL: Record<MeetingStatus, string> = {
  scheduled: 'Scheduled', running: 'Running', paused: 'Paused', summarizing: 'Summarizing', ended: 'Ended', failed: 'Failed',
};
export const STATUS_TONE: Record<MeetingStatus, ChipTone> = {
  scheduled: 'neutral', running: 'live', paused: 'waiting', summarizing: 'working', ended: 'good', failed: 'bad',
};

export function StatusChip({ status }: { status: MeetingStatus }) {
  return <Chip tone={STATUS_TONE[status]}>{STATUS_LABEL[status]}</Chip>;
}

/** True when any participant runs on the mock or demo runtime: their words are not real agent output. */
export function useSimulated(m: MeetingView | undefined): boolean {
  const employees = useEmployees().data ?? [];
  return !!m && (!!m.simulated || m.participants.some((p) => SIMULATED_PROVIDERS.includes(employees.find((e) => e.id === p)?.provider ?? '')));
}
