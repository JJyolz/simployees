import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { SendMessageDialog } from '../messages/SendMessageDialog';
import { AssignTaskDialog } from '../tasks/AssignTaskDialog';
import { AgentInspector } from './AgentInspector';

interface OpenOptions { /** Called once when the inspector closes (the office uses it to return focus to the map). */ onClose?: () => void }
interface Inspector { open: (employeeId: string, options?: OpenOptions) => void }

const Ctx = createContext<Inspector>({ open: () => {} });
/** Open the inspector for an employee from anywhere under the app shell. */
export const useInspector = () => useContext(Ctx);

type Side = { kind: 'assign' | 'message'; employeeId: string } | null;

/** Owns the one inspector sheet (and the message / assign dialogs it launches). */
export function InspectorProvider({ children }: { children: ReactNode }) {
  const [id, setId] = useState<string | null>(null);
  const [side, setSide] = useState<Side>(null);
  const onClose = useRef<(() => void) | undefined>(undefined);
  const open = useCallback((employeeId: string, options?: OpenOptions) => { onClose.current = options?.onClose; setId(employeeId); }, []);
  const value = useMemo(() => ({ open }), [open]);
  const closeSide = (o: boolean) => { if (!o) setSide(null); };

  return (
    <Ctx.Provider value={value}>
      {children}
      <AgentInspector employeeId={id} onOpenEmployee={setId}
        onOpenChange={(o) => { if (!o) { setId(null); const f = onClose.current; onClose.current = undefined; f?.(); } }}
        onMessage={(e) => setSide({ kind: 'message', employeeId: e })} onAssign={(e) => setSide({ kind: 'assign', employeeId: e })} />
      <AssignTaskDialog open={side?.kind === 'assign'} onOpenChange={closeSide} employeeId={side?.kind === 'assign' ? side.employeeId : undefined} />
      <SendMessageDialog open={side?.kind === 'message'} onOpenChange={closeSide} recipientId={side?.kind === 'message' ? side.employeeId : undefined} />
    </Ctx.Provider>
  );
}
