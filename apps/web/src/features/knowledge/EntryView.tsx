import { useState } from 'react';
import { Link } from 'react-router';
import { Button } from '../../components/ui/button';
import { Chip } from '../../components/ui/chip';
import { Dialog, DialogContent } from '../../components/ui/dialog';
import { useNames } from '../../lib/queries';
import type { KnowledgeView } from '../../lib/types';
import { time } from '../inspector/ui';
import { EntryDialog } from './EntryDialog';
import { KIND_LABEL, SCOPE_LABEL, sourceOf } from './labels';
import { useKnowledgeMutations, useVersions } from './useKnowledge';

export function WrittenBy({ entry }: { entry: KnowledgeView }) {
  const name = useNames();
  if (entry.createdBy === 'ceo') return <span>Written by the CEO</span>;
  return <span>Written by {name(entry.createdBy)}{entry.createdBy.startsWith('emp_') ? ' (agent)' : ''}</span>;
}

/** One entry in full: its text as plain text, where it came from, version history, and edit/delete for the CEO. */
export function EntryView({ entry, onClose }: { entry: KnowledgeView; onClose: () => void }) {
  const [editing, setEditing] = useState(false);
  const [history, setHistory] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const versions = useVersions(entry.id, history);
  const { remove } = useKnowledgeMutations();
  const src = sourceOf(entry.sourceRef);
  const memory = entry.kind === 'memory';
  return (
    <>
      <Dialog open={!editing} onOpenChange={(o) => { if (!o) onClose(); }}>
        <DialogContent size="lg" title={entry.title}
          description={<span className="flex flex-wrap items-center gap-x-3 gap-y-1"><WrittenBy entry={entry} /><span>Version {entry.version}, updated {time(entry.updatedAt)}</span></span>}>
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <Chip>{KIND_LABEL[entry.kind]}</Chip><Chip>{SCOPE_LABEL[entry.scope]}</Chip>
            {entry.tags ? <Chip>{entry.tags}</Chip> : null}
            {src ? (src.to ? <Link to={src.to} className="text-small text-action underline">{src.label}</Link> : <span className="text-small text-ink-2">{src.label}</span>) : null}
          </div>
          <div className="max-h-[50vh] overflow-y-auto whitespace-pre-wrap break-words rounded-sm bg-bg-sunken p-4 text-read">{entry.body}</div>
          {history ? (
            <ul aria-label="Version history" className="mt-4 flex flex-col gap-2">
              {versions.isLoading ? <li className="text-small text-muted">Loading…</li> : null}
              {versions.data?.length === 0 ? <li className="text-small text-muted">This is the first version; nothing was replaced yet.</li> : null}
              {versions.data?.map((v) => (
                <li key={v.version} className="rounded-sm border border-line p-3 text-small">
                  <div className="mb-1 text-label text-muted">Version {v.version}, replaced {time(v.createdAt)}</div>
                  <div className="font-medium">{v.title}</div>
                  <div className="whitespace-pre-wrap break-words text-ink-2">{v.body}</div>
                </li>
              ))}
            </ul>
          ) : null}
          <div className="mt-5 flex items-center justify-end gap-3 border-t border-line pt-5">
            <Button variant="quiet" onClick={() => setHistory((h) => !h)}>{history ? 'Hide history' : 'Version history'}</Button>
            {confirm ? (
              <Button variant="danger" disabled={remove.isPending} onClick={() => remove.mutate(entry.id, { onSuccess: onClose })}>Confirm delete</Button>
            ) : <Button variant="quiet" onClick={() => setConfirm(true)}>Delete</Button>}
            {memory ? null : <Button variant="primary" onClick={() => setEditing(true)}>Edit</Button>}
          </div>
        </DialogContent>
      </Dialog>
      {editing ? <EntryDialog entry={entry} open onOpenChange={(o) => { if (!o) setEditing(false); }} /> : null}
    </>
  );
}
