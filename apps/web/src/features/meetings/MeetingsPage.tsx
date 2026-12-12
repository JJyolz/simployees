import { useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { CalendarClock, Plus } from 'lucide-react';
import { MEETING_TYPE_LABELS, MEETING_TYPES, type MeetingType } from '@simployees/shared';
import { PageHeader } from '../../components/PageHeader';
import { SimulatedBadge } from '../../components/SimulatedBadge';
import { Button } from '../../components/ui/button';
import { EmptyState } from '../../components/ui/empty-state';
import { useNames } from '../../lib/queries';
import type { MeetingView } from '../../lib/types';
import { CreateMeetingDialog, type MeetingPrefill } from './CreateMeetingDialog';
import { MeetingRoom } from './MeetingRoom';
import { StatusChip, useSimulated } from './status';
import { useMeetings } from './useMeetings';

function Row({ m, onOpen }: { m: MeetingView; onOpen: () => void }) {
  const name = useNames();
  const simulated = useSimulated(m);
  return (
    <li>
      <button type="button" onClick={onOpen} className="grid w-full grid-cols-[minmax(0,1.4fr)_170px_minmax(0,1.6fr)_120px] items-center gap-4 border-b border-line px-5 py-3 text-left transition-colors duration-150 last:border-b-0 hover:bg-surface-2">
        <span className="flex min-w-0 items-center gap-2"><span className="truncate text-body font-medium text-ink">{m.title}</span>{simulated ? <SimulatedBadge /> : null}</span>
        <span className="text-small text-ink-2">{MEETING_TYPE_LABELS[m.type]}</span>
        <span className="truncate text-small text-ink-2">{m.participants.map((p) => name(p)).join(', ')}</span>
        <span className="justify-self-end"><StatusChip status={m.status} /></span>
      </button>
    </li>
  );
}

export function MeetingsPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const meetings = useMeetings();
  const [creating, setCreating] = useState(false);
  const [params, setParams] = useSearchParams();
  const [prefill, setPrefill] = useState<MeetingPrefill | undefined>();
  // /meetings?new=<type>&title=…&with=<ids> comes from the command palette
  useEffect(() => {
    const type = params.get('new');
    if (!type || !(MEETING_TYPES as readonly string[]).includes(type)) return;
    setPrefill({ type: type as MeetingType, title: params.get('title') ?? '', people: (params.get('with') ?? '').split(',').filter(Boolean) });
    setCreating(true);
    setParams({}, { replace: true });
  }, [params, setParams]);
  const list = meetings.data ?? [];

  if (id) return <MeetingRoom id={id} onBack={() => navigate('/meetings')} />;
  return (
    <div className="mx-auto max-w-[1200px] px-4 py-6 min-[900px]:px-8 min-[900px]:py-10">
      <PageHeader title="Meetings" lead="Bounded meetings: every employee speaks in turn as their own agent, then the chair writes the summary, decisions and action items."
        actions={<Button variant="primary" onClick={() => setCreating(true)}><Plus aria-hidden className="size-4" />New meeting</Button>} />
      {list.length ? (
        <section className="rounded-md border border-line bg-surface">
          <div aria-hidden className="grid grid-cols-[minmax(0,1.4fr)_170px_minmax(0,1.6fr)_120px] gap-4 border-b border-line px-5 py-2 text-label text-muted">
            <span>Meeting</span><span>Type</span><span>Participants</span><span className="justify-self-end">Status</span>
          </div>
          <ul aria-label="Meetings">{list.map((m) => <Row key={m.id} m={m} onOpen={() => navigate(`/meetings/${m.id}`)} />)}</ul>
        </section>
      ) : meetings.isLoading ? null : (
        <EmptyState icon={CalendarClock} title="No meetings yet" action={<Button onClick={() => setCreating(true)}>New meeting</Button>}>
          Invite two to six employees, set an objective, and they discuss it for a fixed number of rounds.
        </EmptyState>
      )}
      <CreateMeetingDialog open={creating} onOpenChange={setCreating} prefill={prefill} onCreated={(m) => navigate(`/meetings/${m.id}`)} />
    </div>
  );
}
