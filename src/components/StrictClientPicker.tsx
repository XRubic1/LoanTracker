import { useEffect, useMemo, useRef, useState } from 'react';
import { exactClientName, matchClientNames } from '@/lib/clientPick';

interface Props {
  /** The chosen client's full name, or '' when none is chosen. */
  value: string;
  onChange: (name: string) => void;
  /** Every client that may be picked. Free text is not accepted. */
  names: string[];
  placeholder?: string;
  className?: string;
  disabled?: boolean;
}

/**
 * Client field that only takes a client from the list: type a few letters, pick a match (arrows + Enter/Tab, or click).
 * Leaving the field with text that is not a client clears it, so a made-up name can never be saved.
 */
export function StrictClientPicker({ value, onChange, names, placeholder = 'Client name', className = '', disabled }: Props) {
  const [text, setText] = useState(value);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const box = useRef<HTMLDivElement>(null);

  // Follow the chosen value when the parent changes it (reset, prefill).
  // Only when it really differs from what is typed: typing a longer name briefly clears the value, which must not wipe the text.
  useEffect(() => setText((t) => ((exactClientName(names, t) ?? '') === value ? t : value)), [value, names]);

  const matches = useMemo(() => matchClientNames(names, text), [names, text]);
  const exact = exactClientName(names, text);
  const invalid = text.trim() !== '' && !exact;

  const choose = (name: string) => {
    setText(name);
    onChange(name);
    setOpen(false);
  };

  const settle = () => {
    setOpen(false);
    if (exact) return choose(exact);
    // One clear match: take it. Otherwise the text is not a client, so drop it.
    if (text.trim() && matches.length === 1) return choose(matches[0]);
    setText('');
    onChange('');
  };

  useEffect(() => {
    const away = (e: MouseEvent) => {
      if (open && box.current && !box.current.contains(e.target as Node)) settle();
    };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  });

  return (
    <div ref={box} className="relative min-w-0">
      <input
        type="text"
        value={text}
        disabled={disabled}
        placeholder={placeholder}
        autoComplete="off"
        role="combobox"
        aria-expanded={open}
        aria-invalid={invalid}
        onChange={(e) => {
          setText(e.target.value);
          setOpen(true);
          setActive(0);
          // A name only counts once it is a full client name.
          onChange(exactClientName(names, e.target.value) ?? '');
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setOpen(true);
            setActive((a) => Math.min(a + 1, matches.length - 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((a) => Math.max(a - 1, 0));
          } else if ((e.key === 'Enter' || e.key === 'Tab') && open && matches[active]) {
            if (e.key === 'Enter') e.preventDefault();
            choose(matches[active]);
          } else if (e.key === 'Escape') {
            setOpen(false);
          }
        }}
        onBlur={() => {
          // A click on a suggestion fires mousedown inside the box first, so blur only settles when focus really left.
          setTimeout(() => {
            if (!box.current?.contains(document.activeElement)) settle();
          }, 0);
        }}
        className={`${className} ${invalid ? 'border-red' : ''}`}
      />
      {open && matches.length > 0 && (
        <ul className="absolute z-[120] left-0 right-0 mt-1 max-h-56 overflow-auto border border-border bg-surface shadow-lg" role="listbox">
          {matches.map((n, i) => (
            <li
              key={n}
              role="option"
              aria-selected={i === active}
              onMouseDown={(e) => {
                e.preventDefault();
                choose(n);
              }}
              onMouseEnter={() => setActive(i)}
              className={`px-2.5 py-1.5 text-xs cursor-pointer truncate ${i === active ? 'bg-[var(--color-row-hover)] text-ink' : 'text-muted'}`}
            >
              {n}
            </li>
          ))}
        </ul>
      )}
      {open && text.trim() !== '' && matches.length === 0 && (
        <div className="absolute z-[120] left-0 right-0 mt-1 border border-border bg-surface px-2.5 py-1.5 text-xs text-muted">No such client</div>
      )}
    </div>
  );
}
