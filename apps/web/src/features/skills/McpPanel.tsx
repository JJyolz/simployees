import { useId, useState, type FormEvent } from 'react';
import { Plug, Plus } from 'lucide-react';
import type { McpView } from '../../lib/types';
import { Button } from '../../components/ui/button';
import { Chip } from '../../components/ui/chip';
import { Dialog, DialogContent } from '../../components/ui/dialog';
import { EmptyState } from '../../components/ui/empty-state';
import { EscalationConfirm } from '../../components/EscalationConfirm';
import { Field, Input, Select, Textarea } from '../../components/ui/field';
import { toast } from '../../components/ui/toast';
import { errText } from './SkillDialogs';
import { useMcp, useMcpMutations, type McpInput } from './useSkills';

/** What an entry runs or connects to; a change to it changes the access of everyone it is assigned to. */
const target = (m: { transport: string; command?: string | null; args?: string[]; url?: string | null }) =>
  JSON.stringify(m.transport === 'stdio' ? [m.transport, m.command ?? '', m.args ?? []] : [m.transport, m.url ?? '']);

/** One argument per line, so arguments with spaces stay whole. */
const toArgs = (s: string) => s.split('\n').map((a) => a.trim()).filter(Boolean);

function McpDialog({ server, open, onOpenChange }: { server?: McpView; open: boolean; onOpenChange: (o: boolean) => void }) {
  const id = useId();
  const [name, setName] = useState(server?.name ?? '');
  const [transport, setTransport] = useState<'stdio' | 'http'>(server?.transport ?? 'stdio');
  const [command, setCommand] = useState(server?.command ?? '');
  const [args, setArgs] = useState((server?.args ?? []).join('\n'));
  const [url, setUrl] = useState(server?.url ?? '');
  const [notes, setNotes] = useState(server?.notes ?? '');
  const [allowInterpreter, setAllowInterpreter] = useState(server?.allowInterpreter ?? false);
  const [allowPrivate, setAllowPrivate] = useState(server?.allowPrivate ?? false);
  const [confirming, setConfirming] = useState<string[] | null>(null);
  const { create, update } = useMcpMutations();
  const m = server ? update : create;
  const ready = name.trim() !== '' && (transport === 'stdio' ? command.trim() !== '' : url.trim() !== '');
  const body: McpInput = transport === 'stdio'
    ? { name: name.trim(), notes, transport, command: command.trim(), args: toArgs(args), allowInterpreter }
    : { name: name.trim(), notes, transport, url: url.trim(), allowPrivate };
  // trusting an entry beyond the launch rules is an escalation (same wording as the server's)
  const raised = [
    ...(transport === 'stdio' && allowInterpreter && !server?.allowInterpreter ? [`MCP server ${name.trim()} may start a shell or script interpreter (${command.trim()})`] : []),
    ...(transport === 'http' && allowPrivate && !server?.allowPrivate ? [`MCP server ${name.trim()} may connect to this computer or a private network address`] : []),
    // the server asks the same when the entry is assigned to someone; here we cannot see that, so we ask on any change
    ...(server && target(body) !== target(server) ? [`MCP server ${name.trim()} will run something else for the employees it is assigned to (tools outside Simployees approval control)`] : []),
  ];
  const send = (confirmed: boolean) => {
    setConfirming(null);
    const b = confirmed ? { ...body, confirmEscalation: true } : body;
    const onSuccess = (s: McpView) => { toast({ tone: 'ok', title: `Saved ${s.name}` }); onOpenChange(false); };
    if (server) update.mutate({ id: server.id, ...b }, { onSuccess }); else create.mutate(b, { onSuccess });
  };
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    if (!ready || m.isPending) return;
    if (raised.length) setConfirming(raised); else send(false);
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={server ? `Edit ${server.name}` : 'Add MCP server'} description="Claude Code starts this program or connects to this address for the Claude employees it is assigned to. Simployees checks it again before every turn.">
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_140px]">
            <Field id={`${id}-name`} label="Name"><Input id={`${id}-name`} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} /></Field>
            <Field id={`${id}-tr`} label="Transport">
              <Select id={`${id}-tr`} value={transport} onChange={(e) => setTransport(e.target.value as 'stdio' | 'http')}>
                <option value="stdio">stdio</option><option value="http">http</option>
              </Select>
            </Field>
          </div>
          {transport === 'stdio' ? (
            <>
              <Field id={`${id}-cmd`} label="Command" hint="A program name like npx, or a full path. No shell syntax.">
                <Input id={`${id}-cmd`} className="font-mono" value={command} onChange={(e) => setCommand(e.target.value)} />
              </Field>
              <Field id={`${id}-args`} label="Arguments" hint="One per line. No shell characters.">
                <Textarea id={`${id}-args`} className="font-mono text-small" value={args} onChange={(e) => setArgs(e.target.value)} />
              </Field>
              <label className="flex items-start gap-2 text-small text-ink-2">
                <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-[var(--action)]" checked={allowInterpreter} onChange={(e) => setAllowInterpreter(e.target.checked)} />
                <span>Allow a shell or script interpreter as the command (cmd, PowerShell, bash, python, node…). Only for a server you trust.</span>
              </label>
            </>
          ) : (
            <>
              <Field id={`${id}-url`} label="URL" hint="An http:// or https:// address.">
                <Input id={`${id}-url`} className="font-mono" value={url} onChange={(e) => setUrl(e.target.value)} />
              </Field>
              <label className="flex items-start gap-2 text-small text-ink-2">
                <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-[var(--action)]" checked={allowPrivate} onChange={(e) => setAllowPrivate(e.target.checked)} />
                <span>Allow an address on this computer or a private network (localhost, 10.x, 192.168.x…). Only for a server you trust.</span>
              </label>
            </>
          )}
          <Field id={`${id}-notes`} label="Notes" hint="Which tools it offers and what access it needs.">
            <Textarea id={`${id}-notes`} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
          {m.isError ? <p role="alert" className="text-small text-danger">{errText(m.error)}</p> : null}
          <div className="flex justify-end gap-2 border-t border-line pt-4">
            <Button onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={!ready || m.isPending}>{server ? 'Save' : 'Add server'}</Button>
          </div>
        </form>
        <EscalationConfirm reasons={confirming} who="Claude employees with this server" onCancel={() => setConfirming(null)} onConfirm={() => send(true)} busy={m.isPending} />
      </DialogContent>
    </Dialog>
  );
}

export function McpPanel() {
  const list = useMcp();
  const { update, remove } = useMcpMutations();
  const [editing, setEditing] = useState<McpView | 'new' | null>(null);
  const servers = list.data ?? [];
  return (
    <section aria-labelledby="mcp-title" className="rounded-md border border-line bg-surface">
      <header className="flex items-center justify-between gap-4 border-b border-line px-5 py-4">
        <div className="flex flex-col gap-1">
          <h2 id="mcp-title" className="text-h3">MCP servers</h2>
          <p className="text-small text-muted">Given to the Claude employees they are assigned to; Claude Code starts or connects to them, Simployees never does. Their tools run outside Simployees approval control, so each call is checked as running a command. Ollama does not support MCP.</p>
        </div>
        <Button onClick={() => setEditing('new')}><Plus className="size-4" aria-hidden />Add server</Button>
      </header>
      {servers.length ? (
        <ul aria-label="MCP servers">
          {servers.map((s) => (
            <li key={s.id} className="flex items-center justify-between gap-4 border-b border-line px-5 py-3 last:border-b-0">
              <div className="flex min-w-0 flex-col gap-1">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="text-body font-medium text-ink">{s.name}</span>
                  <Chip>{s.transport}</Chip>
                  {s.enabled ? null : <Chip tone="bad">Disabled</Chip>}
                  {s.allowInterpreter ? <Chip tone="waiting">Interpreter allowed</Chip> : null}
                  {s.allowPrivate ? <Chip tone="waiting">Private address allowed</Chip> : null}
                </span>
                <span className="truncate font-mono text-label text-ink-2">{s.transport === 'stdio' ? [s.command, ...s.args].join(' ') : s.url}</span>
                {s.notes ? <span className="truncate text-label text-muted">{s.notes}</span> : null}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button size="sm" variant="quiet" onClick={() => update.mutate({ id: s.id, enabled: !s.enabled })}>{s.enabled ? 'Disable' : 'Enable'}</Button>
                <Button size="sm" variant="quiet" onClick={() => setEditing(s)}>Edit</Button>
                <Button size="sm" variant="quiet" aria-label={`Delete ${s.name}`} onClick={() => { if (confirm(`Delete ${s.name}? Employees lose it too.`)) remove.mutate(s.id); }}>Delete</Button>
              </div>
            </li>
          ))}
        </ul>
      ) : list.isLoading ? null : (
        <div className="p-5"><EmptyState icon={Plug} title="No MCP servers">Add one to give Claude employees extra tools.</EmptyState></div>
      )}
      {editing ? <McpDialog key={editing === 'new' ? 'new' : editing.id} server={editing === 'new' ? undefined : editing} open onOpenChange={(o) => { if (!o) setEditing(null); }} /> : null}
    </section>
  );
}
