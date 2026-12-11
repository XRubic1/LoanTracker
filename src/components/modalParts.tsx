/** Small pieces for the popups: black-and-white line icons, a figure tile and an icon button. */
import type { ReactNode } from 'react';

const base = { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true } as const;

export const Icon = {
  x: (p: { className?: string }) => (
    <svg {...base} className={p.className ?? 'w-4 h-4'}><path d="M6 6l12 12M18 6L6 18" /></svg>
  ),
  check: (p: { className?: string }) => (
    <svg {...base} className={p.className ?? 'w-4 h-4'}><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
  ),
  checkCircle: (p: { className?: string }) => (
    <svg {...base} className={p.className ?? 'w-4 h-4'}><circle cx="12" cy="12" r="9" /><path d="M8 12.5l3 3 5-6" /></svg>
  ),
  trash: (p: { className?: string }) => (
    <svg {...base} className={p.className ?? 'w-4 h-4'}><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a1 1 0 001 1h8a1 1 0 001-1l1-12M9 7V4h6v3" /></svg>
  ),
  edit: (p: { className?: string }) => (
    <svg {...base} className={p.className ?? 'w-4 h-4'}><path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4" /></svg>
  ),
  print: (p: { className?: string }) => (
    <svg {...base} className={p.className ?? 'w-4 h-4'}><path d="M7 9V4h10v5M7 17H5a1 1 0 01-1-1v-5a2 2 0 012-2h12a2 2 0 012 2v5a1 1 0 01-1 1h-2M7 14h10v6H7z" /></svg>
  ),
  eyeOff: (p: { className?: string }) => (
    <svg {...base} className={p.className ?? 'w-4 h-4'}><path d="M3 3l18 18M10.6 6.2A9.8 9.8 0 0112 6c5 0 8.5 4 9.5 6a14 14 0 01-2.6 3.5M6.5 7.6A14 14 0 002.5 12c1 2 4.5 6 9.5 6 1.5 0 2.8-.4 4-1M9.9 9.9a3 3 0 004.2 4.2" /></svg>
  ),
  eye: (p: { className?: string }) => (
    <svg {...base} className={p.className ?? 'w-4 h-4'}><path d="M2.5 12C3.5 10 7 6 12 6s8.5 4 9.5 6c-1 2-4.5 6-9.5 6s-8.5-4-9.5-6z" /><circle cx="12" cy="12" r="3" /></svg>
  ),
  undo: (p: { className?: string }) => (
    <svg {...base} className={p.className ?? 'w-4 h-4'}><path d="M9 14L4 9l5-5M4 9h10a6 6 0 010 12h-3" /></svg>
  ),
  calendar: (p: { className?: string }) => (
    <svg {...base} className={p.className ?? 'w-4 h-4'}><rect x="4" y="5" width="16" height="15" rx="2" /><path d="M4 10h16M8 3v4M16 3v4" /></svg>
  ),
  note: (p: { className?: string }) => (
    <svg {...base} className={p.className ?? 'w-4 h-4'}><path d="M5 4h14v12l-4 4H5zM15 20v-4h4M8 9h8M8 13h5" /></svg>
  ),
  dollar: (p: { className?: string }) => (
    <svg {...base} className={p.className ?? 'w-4 h-4'}><path d="M12 3v18M16.5 7.5C15.7 6.6 14.1 6 12 6c-2.5 0-4 1-4 2.7 0 4 8.5 1.6 8.5 5.6 0 1.7-1.7 2.7-4.5 2.7-2.3 0-4-.7-4.8-1.8" /></svg>
  ),
  alert: (p: { className?: string }) => (
    <svg {...base} className={p.className ?? 'w-4 h-4'}><path d="M12 4l9 16H3L12 4zM12 10v4M12 17.2v.1" /></svg>
  ),
  user: (p: { className?: string }) => (
    <svg {...base} className={p.className ?? 'w-4 h-4'}><circle cx="12" cy="8" r="4" /><path d="M4 20c1-4 4.5-6 8-6s7 2 8 6" /></svg>
  ),
  repeat: (p: { className?: string }) => (
    <svg {...base} className={p.className ?? 'w-4 h-4'}><path d="M4 11V9a3 3 0 013-3h11M15 3l3 3-3 3M20 13v2a3 3 0 01-3 3H6M9 21l-3-3 3-3" /></svg>
  ),
  stack: (p: { className?: string }) => (
    <svg {...base} className={p.className ?? 'w-4 h-4'}><path d="M12 4l9 4.5-9 4.5-9-4.5L12 4zM3 12.5l9 4.5 9-4.5M3 16.5l9 4.5 9-4.5" /></svg>
  ),
  list: (p: { className?: string }) => (
    <svg {...base} className={p.className ?? 'w-4 h-4'}><path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01" /></svg>
  ),
  coins: (p: { className?: string }) => (
    <svg {...base} className={p.className ?? 'w-4 h-4'}><ellipse cx="9" cy="7" rx="5" ry="3" /><path d="M4 7v5c0 1.7 2.2 3 5 3s5-1.3 5-3V7M14 11.5c.6.2 1.3.3 2 .3 2.8 0 5-1.3 5-3V7c0-1.7-2.2-3-5-3-.7 0-1.3.1-2 .3M14 17v1c0 1.7 2.2 3 5 3" /></svg>
  ),
  refresh: (p: { className?: string }) => (
    <svg {...base} className={p.className ?? 'w-4 h-4'}><path d="M20 11a8 8 0 00-14.3-4.5L4 9M4 4v5h5M4 13a8 8 0 0014.3 4.5L20 15M20 20v-5h-5" /></svg>
  ),
  mail: (p: { className?: string }) => (
    <svg {...base} className={p.className ?? 'w-4 h-4'}><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 7l9 6 9-6" /></svg>
  ),
  chart: (p: { className?: string }) => (
    <svg {...base} className={p.className ?? 'w-4 h-4'}><path d="M4 20V4M4 20h16M8 16v-5M12 16V8M16 16v-3M20 16V6" /></svg>
  ),
  trend: (p: { className?: string }) => (
    <svg {...base} className={p.className ?? 'w-4 h-4'}><path d="M3 17l6-6 4 4 8-8M15 7h6v6" /></svg>
  ),
  wallet: (p: { className?: string }) => (
    <svg {...base} className={p.className ?? 'w-4 h-4'}><path d="M4 7a2 2 0 012-2h11v4M4 7v11a2 2 0 002 2h13a1 1 0 001-1V9a1 1 0 00-1-1H6a2 2 0 01-2-1zM16 14h2" /></svg>
  ),
  gauge: (p: { className?: string }) => (
    <svg {...base} className={p.className ?? 'w-4 h-4'}><path d="M4 16a8 8 0 1116 0M12 16l4-5M7 16h.01M12 8v.01M17 16h.01" /></svg>
  ),
  fuel: (p: { className?: string }) => (
    <svg {...base} className={p.className ?? 'w-4 h-4'}><path d="M5 20V5a1 1 0 011-1h7a1 1 0 011 1v15M3 20h13M14 9h2a2 2 0 012 2v5a1.5 1.5 0 003 0V8l-3-3M7 8h5" /></svg>
  ),
  box: (p: { className?: string }) => (
    <svg {...base} className={p.className ?? 'w-4 h-4'}><path d="M12 3l8 4v10l-8 4-8-4V7l8-4zM4 7l8 4 8-4M12 11v10" /></svg>
  ),
  shield: (p: { className?: string }) => (
    <svg {...base} className={p.className ?? 'w-4 h-4'}><path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6l7-3z" /></svg>
  ),
  clock: (p: { className?: string }) => (
    <svg {...base} className={p.className ?? 'w-4 h-4'}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
  ),
  users: (p: { className?: string }) => (
    <svg {...base} className={p.className ?? 'w-4 h-4'}><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c.8-3.5 3.5-5.5 6.5-5.5s5.700 2 6.500 5.500M16 5.200a3.500 3.500 0 010 5.600M18 14.800c1.700.7 3 2.400 3.500 5.200" /></svg>
  ),
};

/** A square icon button for the foot of a popup. Always has a label for screen readers and a tooltip. */
export function IconButton({
  label,
  onClick,
  children,
  tone = 'plain',
  disabled,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
  tone?: 'plain' | 'danger';
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={label}
      aria-label={label}
      className={`flex h-9 w-9 items-center justify-center rounded-lg border border-border bg-transparent text-muted2 transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
        tone === 'danger' ? 'hover:border-red/40 hover:bg-red/10 hover:text-red' : 'hover:border-accent hover:text-accent'
      }`}
    >
      {children}
    </button>
  );
}

/** One figure with a small icon and a short title. */
export function Tile({ icon, label, value, tone = 'ink', big }: { icon: ReactNode; label: string; value: ReactNode; tone?: 'ink' | 'yellow' | 'green' | 'accent' | 'red'; big?: boolean }) {
  const color = tone === 'yellow' ? 'text-yellow' : tone === 'green' ? 'text-green' : tone === 'accent' ? 'text-accent' : tone === 'red' ? 'text-red' : 'text-ink';
  return (
    <div className="rounded-xl bg-surface px-3 py-2.5" title={label}>
      <div className="mb-1 flex items-center gap-1.5 text-muted">
        {icon}
        <span className="text-[10px] font-medium uppercase tracking-widest">{label}</span>
      </div>
      <div className={`font-mono font-semibold tabular-nums ${big ? 'text-[20px]' : 'text-[15px]'} ${color}`}>{value}</div>
    </div>
  );
}
