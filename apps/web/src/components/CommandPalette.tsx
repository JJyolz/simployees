import { ObjectiveBrief } from '../features/projects/ObjectiveBrief';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError, api } from '../lib/api';
import { keys } from '../lib/queries';
import { statsKeys } from '../features/command/useStats';
import { confirmText, describeAction, usePalette, type ExecResult, type Plan, type PlanError } from '../features/command/palette';
import { Button } from './ui/button';
import { Dialog, DialogContent } from './ui/dialog';
import { Input } from './ui/field';
import { toast } from './ui/toast';

const DEBOUNCE_MS = 250;
type Planned = (Plan | PlanError) & { text: string };

/** Ctrl+K opens it from anywhere. Typing shows the plan live; nothing runs until Enter, and flagged plans ask once more. */
export function CommandPalette() {
  const { open, initial, setOpen } = usePalette();
  const [draft, draftObjective] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [planned, setPlanned] = useState<Planned | null>(null);
  const [step, setStep] = useState<'type' | 'confirm'>('type');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const seq = useRef(0);
  const navigate = useNavigate();
  const qc = useQueryClient();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setOpen(!usePalette.getState().open); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setOpen]);

  useEffect(() => {
    if (!open) return;
    const f = requestAnimationFrame(() => input.current?.focus());
    return () => cancelAnimationFrame(f);
  }, [open, step]);

  useEffect(() => {
    if (open && initial) { setStep('type'); setText(initial); setProblem(null); }
  }, [open, initial]);

  const plan = async (t: string): Promise<Planned | null> => {
    const mine = ++seq.current;
    try {
      const r = await api<Plan | PlanError>('POST', '/api/commands/plan', { text: t });
      if (mine !== seq.current) return null; // a newer request owns the screen
      const p = { ...r, text: t };
      setPlanned(p);
      return p;
    } catch (e) {
      if (mine === seq.current) setPlanned({ error: e instanceof ApiError ? e.message : String(e), text: t });
      return null;
    }
  };

  // live parse while typing
  useEffect(() => {
    const t = text.trim();
    if (!t) { seq.current++; setPlanned(null); return; }
    const id = setTimeout(() => void plan(t), DEBOUNCE_MS);
    return () => clearTimeout(id);
  }, [text]);

  const reset = () => { setText(''); setPlanned(null); setStep('type'); setProblem(null); setBusy(false); seq.current++; };
  const onOpenChange = (o: boolean) => { setOpen(o); if (!o) reset(); };

  const run = async (p: Plan, confirm: boolean) => {
    setBusy(true);
    setProblem(null);
    try {
      const r = await api<ExecResult>('POST', '/api/commands/execute', { planId: p.planId, ...(confirm ? { confirm: true } : {}) });
      void Promise.all([keys.employees, keys.bootstrap, keys.tasks, keys.approvals, ['projects'], ['departments'], statsKeys.all].map((k) => qc.invalidateQueries({ queryKey: k })));
      const failed = r.results.find((x) => !x.ok);
      if (failed || !r.ok) toast({ tone: 'error', title: 'The command did not finish', detail: `${failed?.error ?? 'Part of it could not be done.'} This plan was used up — retype the command to try again.` });
      else toast({ tone: 'ok', title: 'Done', detail: r.results.map((x) => x.message).join('. ') });
      onOpenChange(false);
      const o = r.results.find((x) => x.open)?.open;
      if (o) navigate(`${o.path}?${new URLSearchParams({ new: o.meetingType, title: o.title, with: o.participantIds.join(',') })}`);
    } catch (e) {
      setBusy(false);
      setStep('type');
      setProblem(e instanceof ApiError ? e.message : String(e));
      void plan(text.trim()); // expired or used: plan it again so Enter works
    }
  };

  const submit = async (ev: FormEvent) => {
    ev.preventDefault();
    const t = text.trim();
    if (!t || busy) return;
    const p = planned && planned.text === t ? planned : await plan(t);
    if (!p || 'error' in p || !p.actions.length) return;
    if (p.requiresConfirm) setStep('confirm');
    else await run(p, false);
  };

  const ready = planned && !('error' in planned) && planned.actions.length ? planned : null;
  const empty = !!planned && !('error' in planned) && !planned.actions.length;
  const openOnly = !!ready?.actions.every((a) => a.type === 'open_meeting');
  const destructive = ready?.reason === 'destructive';

  if (draft !== null) return <ObjectiveBrief initial={draft} close={() => draftObjective(null)} />;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Command palette" description="Say what you want done in plain words. You see the plan before anything runs.">
        {step === 'confirm' && ready ? (
          <div className="flex flex-col gap-4">
            <p className="text-read text-ink">{ready.summary}</p>
            <p role="alert" className={ready.reason === 'hire' ? 'rounded-sm border border-line-strong bg-bg-sunken px-3 py-2 text-small text-ink-2' : 'rounded-sm border border-[rgb(242_109_109/0.35)] bg-danger-soft px-3 py-2 text-small text-danger'}>{confirmText(ready)}</p>
            <ol aria-label="Planned actions" className="flex list-decimal flex-col gap-1 pl-5 text-small text-ink-2">
              {ready.actions.map((a, i) => <li key={i}>{describeAction(a)}</li>)}
            </ol>
            <div className="flex justify-end gap-3 border-t border-line pt-4">
              <Button onClick={() => setStep('type')} disabled={busy}>Back</Button>
              <Button variant={destructive ? 'danger' : 'primary'} autoFocus disabled={busy} onClick={() => void run(ready, true)}>
                {busy ? 'Running…' : 'Confirm and run'}
              </Button>
            </div>
          </div>
        ) : (
          <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4" noValidate>
            <div className="flex flex-col gap-2">
              <label htmlFor="palette-input" className="text-label font-medium text-ink-2">Command</label>
              <Input id="palette-input" ref={input} value={text} onChange={(e) => setText(e.target.value)} maxLength={500} autoComplete="off"
                placeholder="Hire three Python developers." aria-describedby="palette-plan" />
            </div>
            <div id="palette-plan" aria-live="polite" className="flex min-h-24 flex-col gap-3">
              {problem ? <p role="alert" className="text-small text-danger">{problem}</p> : null}
              {ready ? (
                <>
                  <p className="text-body text-ink">{ready.summary}</p>
                  <ol aria-label="Planned actions" className="flex list-decimal flex-col gap-1 pl-5 text-small text-ink-2">
                    {ready.actions.map((a, i) => <li key={i}>{describeAction(a)}</li>)}
                  </ol>
                  {ready.requiresConfirm ? <p className="text-label text-muted">This will ask you to confirm first.</p> : null}
                </>
              ) : empty ? (
                <p className="text-small text-danger">That plan has nothing to do, so it cannot run. Rephrase the command.</p>
              ) : planned && 'error' in planned ? (
                <>
                  <p className="text-small text-ink-2">{planned.error}</p>
                  {planned.suggestions?.length ? (
                    <ul aria-label="Suggestions" className="flex flex-wrap gap-2">
                      {planned.suggestions.map((s) => (
                        <li key={s}><Button size="sm" onClick={() => { setText(s); input.current?.focus(); }}>{s}</Button></li>
                      ))}
                    </ul>
                  ) : null}
                </>
              ) : <p className="text-small text-muted">Try "Hire two QA testers.", "Create a research department." or "Stop all running agents."</p>}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
              <span className="text-label text-muted">Enter to {ready?.requiresConfirm ? 'review' : openOnly ? 'open' : 'run'} · Esc to close</span>
              <Button type="button" disabled={busy} onClick={() => { draftObjective(text.trim()); onOpenChange(false); }}>Plan objective</Button>
              <Button type="submit" variant="primary" disabled={!text.trim() || busy}>{ready?.requiresConfirm ? 'Review' : openOnly ? 'Open' : 'Run'}</Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
