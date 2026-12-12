import { Button } from '../../components/ui/button';
import { Dialog, DialogContent } from '../../components/ui/dialog';
import type { EmployeeView } from '../../lib/types';
import { errText, useOrgWrite } from './useOrgApi';

/** Confirms a new reporting line. The server rejects loops; its words are shown here. */
export function ReparentDialog({ employee, manager, onClose }: { employee: EmployeeView | null; manager: EmployeeView | null; onClose: () => void }) {
  const save = useOrgWrite<unknown, { managerId: string | null }>('PATCH', `/api/employees/${employee?.id}`, () => { save.reset(); onClose(); });
  const close = (o: boolean) => { if (!o) { save.reset(); onClose(); } };
  return (
    <Dialog open={!!employee} onOpenChange={close}>
      {employee ? (
        <DialogContent title="Change reporting line"
          description={manager ? `${employee.name} will report to ${manager.name}.` : `${employee.name} will report to you, the CEO.`}>
          <div className="flex flex-col gap-4">
            <p className="text-small text-ink-2">
              {employee.managerId ? 'Their current manager stays in the company; only this line changes.' : 'They have no manager today.'}
              {' '}Managers delegate work. They never gain permissions from this.
            </p>
            {save.isError ? <p role="alert" className="text-small text-danger">{errText(save.error)}</p> : null}
            <div className="flex justify-end gap-2">
              <Button onClick={() => close(false)}>Cancel</Button>
              <Button variant="primary" disabled={save.isPending} onClick={() => save.mutate({ managerId: manager?.id ?? null })}>Change reporting line</Button>
            </div>
          </div>
        </DialogContent>
      ) : null}
    </Dialog>
  );
}
