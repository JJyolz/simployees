import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Send } from 'lucide-react';
import { parseMentions } from '@simployees/shared';
import { Button } from '../../components/ui/button';
import { Textarea } from '../../components/ui/field';
import { cn } from '../../lib/cn';
import { useEmployees, useOrgData } from '../../lib/queries';
import { activeMention, applyMention, filterOptions, mentionOptions, type MentionOption } from './autocomplete';

/**
 * The CEO's message box. Typing `@` offers employees, title aliases and departments. Names that match nobody
 * (or more than one person) are flagged before sending. `disabledReason` turns it read-only with the reason shown.
 */
export function Composer({ onSend, pending, disabledReason, placeholder, label = 'Message' }: {
  onSend: (body: string) => void; pending?: boolean; disabledReason?: string | null; placeholder?: string; label?: string;
}) {
  const id = useId();
  const employees = useEmployees().data ?? [];
  const { departments } = useOrgData();
  const [text, setText] = useState('');
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const nextCaret = useRef<number | null>(null);
  // Move the caret in the same commit as the inserted text, so a fast typist cannot be overtaken by it.
  useLayoutEffect(() => {
    if (nextCaret.current === null) return;
    ref.current?.focus();
    ref.current?.setSelectionRange(nextCaret.current, nextCaret.current);
    nextCaret.current = null;
  }, [text]);

  const options = useMemo(() => mentionOptions(employees, departments), [employees, departments]);
  const mention = dismissed ? null : activeMention(text, caret);
  const shown = mention ? filterOptions(options, mention.query) : [];
  const open = shown.length > 0;
  const parsed = useMemo(() => parseMentions(text, { employees, departments }), [text, employees, departments]);
  const warn = parsed.unresolved.map((t) => {
    const c = parsed.candidates[t];
    return c ? `@${t} could mean ${c.join(' or ')}. Type the full name.` : `@${t} matches nobody. Nothing will be sent to it.`;
  });
  const blocked = !!disabledReason;

  const pick = (o: MentionOption) => {
    if (!mention) return;
    const r = applyMention(text, caret, mention.start, o);
    nextCaret.current = r.caret;
    setText(r.text); setCaret(r.caret); setActive(0);
  };
  const submit = () => {
    if (blocked || pending || !text.trim()) return;
    onSend(text.trim());
    setText(''); setCaret(0);
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (open) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => (a + 1) % shown.length); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => (a - 1 + shown.length) % shown.length); return; }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pick(shown[active] ?? shown[0]!); return; }
      if (e.key === 'Escape') { e.preventDefault(); setDismissed(true); return; }
    }
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); }
  };

  return (
    <form onSubmit={(e) => { e.preventDefault(); submit(); }} className="border-t border-line p-4">
      {blocked ? <p role="status" className="mb-2 text-small text-muted">{disabledReason}</p> : null}
      <div className="relative">
        {open ? (
          <ul id={`${id}-list`} role="listbox" aria-label="Mention suggestions"
            className="absolute bottom-full left-0 z-10 mb-2 max-h-64 w-80 overflow-y-auto rounded-md border border-line-strong bg-surface py-1">
            {shown.map((o, i) => (
              <li key={o.id} id={`${id}-o${i}`} role="option" aria-selected={i === active}
                onMouseDown={(e) => { e.preventDefault(); pick(o); }}
                className={cn('flex cursor-pointer items-baseline justify-between gap-3 px-3 py-2 text-small', i === active ? 'bg-surface-2 text-ink' : 'text-ink-2')}>
                <span className="truncate">{o.label}</span>
                <span className="shrink-0 text-label text-muted">{o.kind === 'department' ? 'Department' : o.hint}</span>
              </li>
            ))}
          </ul>
        ) : null}
        <label htmlFor={`${id}-box`} className="sr-only">{label}</label>
        <Textarea ref={ref} id={`${id}-box`} value={text} disabled={blocked} maxLength={8000} rows={3}
          role="combobox" aria-expanded={open} aria-controls={`${id}-list`} aria-autocomplete="list"
          aria-activedescendant={open ? `${id}-o${active}` : undefined}
          placeholder={blocked ? '' : placeholder ?? 'Write a message. Type @ to mention a person or a department.'}
          onChange={(e) => { setText(e.target.value); setCaret(e.target.selectionStart); setActive(0); setDismissed(false); }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)} onKeyDown={onKey} className="min-h-[5.5rem]" />
      </div>
      {warn.length ? (
        <ul aria-label="Mention warnings" className="mt-2 flex flex-col gap-1">
          {warn.map((w) => <li key={w} role="alert" className="text-label text-[var(--act-rate-limited)]">{w}</li>)}
        </ul>
      ) : null}
      <div className="mt-3 flex items-center justify-between gap-3">
        <span className="text-label text-muted">Enter sends. Shift+Enter adds a line.</span>
        <Button type="submit" variant="primary" disabled={blocked || pending || !text.trim()}>
          <Send aria-hidden className="size-4" />{pending ? 'Sending…' : 'Send'}
        </Button>
      </div>
    </form>
  );
}
