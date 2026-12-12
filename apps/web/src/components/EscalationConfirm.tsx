import { Button } from './ui/button';
import { Dialog, DialogContent } from './ui/dialog';

/**
 * "Give more access?": lists each escalation (shared `escalations()` wording) before a change that raises an
 * employee's access. Confirming is what lets a client send `confirmEscalation: true`; the server refuses without it.
 */
export function EscalationConfirm({ reasons, who, onCancel, onConfirm, busy = false, confirmLabel = 'Confirm and save' }: {
  reasons: string[] | null; who: string; onCancel: () => void; onConfirm: () => void; busy?: boolean; confirmLabel?: string;
}) {
  return (
    <Dialog open={!!reasons?.length} onOpenChange={(o) => { if (!o) onCancel(); }}>
      <DialogContent title="Give more access?" description={`This lets ${who} do more without asking you:`}>
        <div className="flex flex-col gap-5">
          <ul aria-label="Escalations" className="flex list-disc flex-col gap-1.5 pl-5 text-small text-ink">
            {(reasons ?? []).map((x) => <li key={x}>{x}</li>)}
          </ul>
          <p className="text-small text-muted">The change is recorded in the audit log with the old and new values.</p>
          <div className="flex justify-end gap-2">
            <Button onClick={onCancel}>Go back</Button>
            <Button variant="primary" disabled={busy} onClick={onConfirm}>{confirmLabel}</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
