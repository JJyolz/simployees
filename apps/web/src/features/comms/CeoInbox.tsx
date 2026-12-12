import { ShieldQuestion } from 'lucide-react';
import { Button } from '../../components/ui/button';
import { useNames, usePendingApprovals } from '../../lib/queries';
import type { MessageView } from '../../lib/types';
import { useApprovalDecision } from '../approvals/decide';
import { MessageRow } from './MessageRow';
import { useCeoInbox } from './useComms';

const APPROVAL_ID = /\bapr_[0-9a-f-]{36}\b/;

/** What was sent to the CEO: replies, system notices and approval requests, which can be decided right here. */
export function CeoInbox({ onOpenSender, simulatedIds }: { onOpenSender?: (id: string) => void; simulatedIds?: ReadonlySet<string> }) {
  const name = useNames();
  const inbox = useCeoInbox();
  const pending = usePendingApprovals();
  const decision = useApprovalDecision();
  const open = new Set((pending.data ?? []).map((a) => a.id));

  if (inbox.isLoading) return <p className="p-5 text-small text-muted">Loading…</p>;
  if (inbox.isError) return <p role="alert" className="p-5 text-small text-danger">Could not load your inbox.</p>;
  if (!inbox.data?.length) return <p className="p-5 text-small text-muted">Your inbox is empty. Replies, notices and approval requests land here.</p>;

  const approvalOf = (m: MessageView) => (m.type === 'approval_request' ? APPROVAL_ID.exec(m.body)?.[0] : undefined);
  return (
    <ul aria-label="CEO inbox" className="px-5">
      {inbox.data.map((m) => {
        const apr = approvalOf(m);
        return (
          <MessageRow key={m.id} m={m} name={name} simulatedIds={simulatedIds} onOpenSender={onOpenSender}>
            {apr ? (
              <div className="mt-2 flex items-center gap-2">
                <ShieldQuestion aria-hidden className="size-4 text-[var(--act-awaiting-approval)]" />
                {open.has(apr) ? (
                  <>
                    <Button size="sm" variant="secondary" disabled={decision.isPending} onClick={() => decision.decide({ id: apr, decision: 'approve' })}>Approve</Button>
                    <Button size="sm" variant="danger" disabled={decision.isPending} onClick={() => decision.decide({ id: apr, decision: 'deny' })}>Deny</Button>
                  </>
                ) : <span className="text-label text-muted">Already decided</span>}
              </div>
            ) : null}
          </MessageRow>
        );
      })}
    </ul>
  );
}
