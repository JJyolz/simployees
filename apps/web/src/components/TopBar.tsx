import { ObjectiveBrief } from '../features/projects/ObjectiveBrief';
import { useState, type ReactNode } from 'react';
import { Plus, Search, Sparkles } from 'lucide-react';
import { HireWithAiDialog } from '../features/hire/HireWithAiDialog';
import { useBootstrap } from '../lib/queries';
import { usePalette } from '../features/command/palette';
import { useEvents } from '../lib/store';
import { useMode } from '../features/demo/mode';
import { cn } from '../lib/cn';
import { Button } from './ui/button';
import { HireDialog } from './HireDialog';
import { StopAllButton } from './StopAllButton';

function ModeChip() {
  const connected = useEvents((s) => s.connected);
  const demo = useMode((s) => s.mode) === 'demo';
  return (
    <span className="inline-flex h-7 shrink-0 items-center gap-2 whitespace-nowrap rounded-sm border border-line-strong px-2.5 text-label font-medium text-ink-2">
      <span aria-hidden className={cn('size-1.5 rounded-full', connected ? 'bg-[var(--act-completed)]' : 'bg-muted')} />
      {demo ? 'Demo company' : 'Live company'}
      <span className="hidden text-muted 2xl:inline">· {connected ? 'connected' : 'reconnecting'}</span>
    </span>
  );
}

export function TopBar({ inbox }: { inbox?: ReactNode }) {
  const [planning, plan] = useState(false);
  const [command, setCommand] = useState('');
  const boot = useBootstrap();
  const [hiring, setHiring] = useState(false);
  const [aiHiring, setAiHiring] = useState(false);
  const openPalette = usePalette((s) => s.setOpen);
  const demo = useMode((s) => s.mode) === 'demo';
  return (
    <header className="flex h-[var(--topbar-h)] shrink-0 items-center justify-between gap-3 border-b border-line bg-bg px-6 max-[899px]:h-auto max-[899px]:min-h-[var(--topbar-h)] max-[899px]:flex-wrap max-[899px]:gap-2 max-[899px]:px-3 max-[899px]:py-2">
      <div className="flex min-w-0 items-center gap-2">
        <p className="max-w-[18ch] min-w-0 truncate text-h3 font-medium tracking-[-0.02em] text-ink max-[899px]:hidden">{boot.data?.company.name ?? 'Your company'}</p>
        <div className="flex shrink-0 items-center gap-4 overflow-hidden max-[899px]:gap-2">
        <ModeChip />
        {boot.data?.testMode ? (
          <span className="inline-flex h-7 shrink-0 items-center whitespace-nowrap rounded-sm border border-[var(--simulated)] px-2.5 text-label font-medium text-[var(--simulated)]">
            <span className="max-[1299px]:hidden">TEST MODE — simulated agents</span>
            <span className="min-[1300px]:hidden">TEST MODE</span>
          </span>
        ) : null}
        </div>
      </div>
      <form className="flex h-10 min-w-[155px] max-w-[540px] flex-1 items-center rounded-md border border-line-strong bg-bg-sunken focus-within:border-action max-[1099px]:hidden"
        onSubmit={e => { e.preventDefault(); openPalette(true, command.trim()); setCommand(''); }}>
        <input aria-label="Company command" placeholder="Give a command…" value={command} onChange={e => setCommand(e.target.value)}
          className="min-w-0 flex-1 bg-transparent px-3 text-small text-ink outline-none placeholder:text-muted" />
        <button type="button" onClick={() => plan(true)} className="px-2 text-small text-action" aria-label="Plan objective">Plan</button>
        <button type="submit" aria-label="Open the command palette" aria-keyshortcuts="Control+K" className="flex h-full items-center gap-2 px-3 text-muted hover:text-ink">
          <Search className="size-4" aria-hidden /><kbd className="whitespace-nowrap font-mono text-label max-[1549px]:hidden">Ctrl K</kbd>
        </button>
      </form>
      <div className="flex shrink-0 items-center gap-2 max-[899px]:gap-1">
        <Button onClick={() => openPalette(true)} className="min-[1100px]:hidden" aria-label="Open the command palette"><Search className="size-4" /></Button>
        {inbox}
        {/* the demo runs no model, so it cannot write a proposal */}
        {demo ? null : (
          <Button onClick={() => setAiHiring(true)}>
            <Sparkles className="size-4" aria-hidden />
            <span className="max-[1259px]:sr-only">Hire with AI</span>
          </Button>
        )}
        <Button variant="primary" onClick={() => setHiring(true)}>
          <Plus className="size-4" aria-hidden />
          <span className="max-[1259px]:sr-only">Hire Agent</span>
        </Button>
        <StopAllButton />
      </div>
      {planning && <ObjectiveBrief initial={command.trim()} close={() => plan(false)} />}
      <HireDialog open={hiring} onOpenChange={setHiring} />
      <HireWithAiDialog open={aiHiring} onOpenChange={setAiHiring} />
    </header>
  );
}
