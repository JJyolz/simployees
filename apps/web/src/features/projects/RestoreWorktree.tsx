import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useContext, useState } from 'react';
import { Button } from '../../components/ui/button';
import { Dialog, DialogContent } from '../../components/ui/dialog';
import { api, ApiError } from '../../lib/api';
import { ServerContracts } from '../../lib/contracts';
import { useMode } from '../demo/mode';
import { useProjectMutation, type ProjectView, type WorktreeView } from './useProjects';

interface Snapshot { ref: string; sha: string; kind: 'turn' | 'backup'; at: string }
interface Rollback { restoredTo: string; backupRef: string; backupSha: string }
interface Backup { backupRef: string | null; sha: string | null; files: string[] }

export function RestoreWorktree({ project, ws, who }: { project: ProjectView; ws: WorktreeView; who: string }) {
  const demo = useMode(s => s.mode === 'demo');
  const supported = useContext(ServerContracts).restore;
  const [open, show] = useState(false);
  const base = '/api/projects/' + project.id + '/worktrees/' + ws.employeeId;
  const qc = useQueryClient();
  const [history, browse] = useState(false);
  const [target, select] = useState<Snapshot>();
  const snapshots = useQuery({
    queryKey: ['projects', project.id, 'snapshots', ws.employeeId], enabled: history && supported && !demo,
    queryFn: () => api<Snapshot[]>('GET', base + '/snapshots'), retry: false, staleTime: 0,
  });
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['task'] }); };
  const restore = useProjectMutation(() => api<Backup>('POST', base + '/restore', {}), refresh);
  const rollback = useProjectMutation((sha: string) => api<Rollback>('POST', base + '/rollback', { sha }), refresh);
  if (!supported) return null;
  if (demo) return <p className="col-span-3 text-label text-muted">Restore is unavailable in demo.</p>;
  return <div className="col-span-3 text-small">
    <div className="flex flex-wrap gap-2">
      <Button size="sm" onClick={() => { restore.reset(); show(true); }}>Restore worktree</Button>
      <Button size="sm" onClick={() => { select(undefined); browse(true); }}>Snapshots</Button>
    </div>
    {rollback.data && <p role="status" className="my-2 break-all">Restored to {rollback.data.restoredTo} · Backup ref {rollback.data.backupRef} · SHA {rollback.data.backupSha}</p>}
    <Dialog open={history} onOpenChange={v => { if (!rollback.isPending) browse(v); }}>
      <DialogContent size="lg" title={target ? 'Roll back working files?' : 'Worktree snapshots'} description={project.name + ' · ' + who + ' · ' + ws.branch}>
        {target ? <div className="space-y-4 text-small">
          <p className="break-all">{new Date(target.at).toLocaleString()} · {target.ref}<br />SHA {target.sha}</p>
          <p>Stop {who} first. Current files will be backed up, then replaced with this snapshot. The branch and other checkouts stay in place.</p>
          {rollback.error && <p role="alert" className="text-danger">{rollback.error.message}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <Button disabled={rollback.isPending} onClick={() => select(undefined)}>Back</Button>
            <Button variant="danger" disabled={rollback.isPending} onClick={e => {
              if (e.detail < 2) rollback.mutate(target.sha, { onSuccess: () => browse(false) });
            }}>Confirm rollback</Button>
          </div>
        </div> : snapshots.isError ? <p role="alert">Snapshots unavailable. {snapshots.error.message} <button className="underline" onClick={() => void snapshots.refetch()}>Retry</button></p>
          : snapshots.isFetching ? <p role="status">Loading snapshots…</p> : !snapshots.data?.length ? <p>No snapshots yet.</p> :
          <ul className="divide-y divide-line">{snapshots.data.map(s => <li key={s.ref} className="flex flex-wrap items-center justify-between gap-3 py-3 text-small">
            <span>{s.kind === 'turn' ? 'Before turn' : 'Backup'} · {new Date(s.at).toLocaleString()} · <code>{s.sha.slice(0,10)}</code></span>
            <Button size="sm" onClick={() => { rollback.reset(); select(s); }}>Review rollback</Button>
          </li>)}</ul>}
      </DialogContent>
    </Dialog>
    {restore.data && <p className="break-all" role="status">{restore.data.backupRef
      ? <>Backup ref <code>{restore.data.backupRef}</code> · SHA <code>{restore.data.sha}</code></> : 'No changes to back up.'}</p>}
    <Dialog open={open} onOpenChange={v => { if (!restore.isPending) show(v); }}>
      <DialogContent title="Restore worktree?" description="Stop the employee first. This changes their working files.">
        <p className="break-words font-medium">{project.name} · {who} · {ws.branch}</p>
        <p className="my-4 text-small">Uncommitted changes will be backed up, tracked files restored to the last commit and new non-ignored files removed.</p>
        {restore.error && <p role="alert" className="mb-3 text-small">{restore.error instanceof ApiError && restore.error.status === 409
          ? 'Stop the employee and wait for the turn to finish. ' : ''}{restore.error.message}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button disabled={restore.isPending} onClick={() => show(false)}>Cancel</Button>
          <Button disabled={restore.isPending} onClick={() => restore.mutate(undefined, { onSuccess: () => show(false) })}>Confirm restore</Button>
        </div>
      </DialogContent>
    </Dialog>
  </div>;
}
