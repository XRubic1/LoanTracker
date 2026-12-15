import { useEffect, useId, useRef, useState } from 'react';
import { fitRect, moveRect, openingRect, resizeRect, type Edge, type Rect } from '@/lib/windowRect';

const screenSize = () => ({ w: window.innerWidth, h: window.innerHeight });

/** Where this window was last left on this computer. */
function remembered(key: string): Rect | null {
  try {
    const rect = JSON.parse(window.localStorage.getItem(key) ?? 'null') as Rect | null;
    return rect && [rect.x, rect.y, rect.w, rect.h].every(Number.isFinite) ? rect : null;
  } catch {
    return null;
  }
}

/** The grab strips along the edges and corners. */
const HANDLES: [Edge, string][] = [
  ['n', 'left-3 right-3 top-0 h-1.5 cursor-ns-resize'],
  ['s', 'left-3 right-3 bottom-0 h-1.5 cursor-ns-resize'],
  ['w', 'top-3 bottom-3 left-0 w-1.5 cursor-ew-resize'],
  ['e', 'top-3 bottom-3 right-0 w-1.5 cursor-ew-resize'],
  ['nw', 'left-0 top-0 h-3 w-3 cursor-nwse-resize'],
  ['ne', 'right-0 top-0 h-3 w-3 cursor-nesw-resize'],
  ['sw', 'bottom-0 left-0 h-3 w-3 cursor-nesw-resize'],
  ['se', 'bottom-0 right-0 h-4 w-4 cursor-nwse-resize'],
];

/**
 * A popup that behaves like a window: dragged by its title bar and resized from any edge or corner. The page
 * behind stays visible but cannot be clicked, so work in the window is not lost by accident.
 */
export function FloatingWindow({
  title,
  storageKey,
  onClose,
  wide,
  children,
}: {
  title: string;
  /** Opens nearly as large as the screen. */
  wide?: boolean;
  /** Under which the position and size are remembered. */
  storageKey: string;
  onClose: () => void;
  /** Laid out in a column that fills the window below the title bar. */
  children: React.ReactNode;
}) {
  const titleId = useId();
  const [rect, setRect] = useState<Rect>(() => fitRect(remembered(storageKey) ?? (wide ? { x: 16, y: 16, w: window.innerWidth - 32, h: window.innerHeight - 32 } : openingRect(screenSize())), screenSize()));
  const drag = useRef<{ part: Edge | 'move'; pointer: number; x: number; y: number; start: Rect } | null>(null);

  useEffect(() => {
    const refit = () => setRect((current) => fitRect(current, screenSize()));
    window.addEventListener('resize', refit);
    return () => window.removeEventListener('resize', refit);
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(rect));
    } catch {
      // Without storage the window simply opens centred next time.
    }
  }, [storageKey, rect]);

  const end = () => {
    drag.current = null;
  };
  const handlers = (part: Edge | 'move') => ({
    onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => {
      // The close button sits on the title bar and must stay clickable.
      if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { part, pointer: e.pointerId, x: e.clientX, y: e.clientY, start: rect };
    },
    onPointerMove: (e: React.PointerEvent) => {
      const from = drag.current;
      if (!from || from.pointer !== e.pointerId) return;
      const [dx, dy] = [e.clientX - from.x, e.clientY - from.y];
      setRect(
        from.part === 'move'
          ? moveRect(from.start, dx, dy, screenSize())
          : resizeRect(from.start, from.part, dx, dy, screenSize())
      );
    },
    onPointerUp: end,
    onPointerCancel: end,
    onLostPointerCapture: end,
  });

  return (
    // No margin, whatever spacing the surrounding page gives its children: it would shift the window.
    <div className="popup fixed inset-0 z-[100] !m-0" role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <div
        className="panel-surface absolute flex flex-col !border-accent shadow-2xl"
        style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
      >
        <div
          {...handlers('move')}
          className="flex shrink-0 cursor-move touch-none select-none items-center gap-3 border-b border-border bg-surface py-2 pl-4 pr-2"
        >
          <h3 id={titleId} className="min-w-0 flex-1 truncate text-sm font-semibold text-ink">
            {title}
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            title="Close"
            className="px-2 py-1 text-sm text-muted hover:text-red"
          >
            ✕
          </button>
        </div>
        <div className="flex min-h-0 flex-1 flex-col">{children}</div>
        {HANDLES.map(([edge, place]) => (
          <div key={edge} data-resize={edge} {...handlers(edge)} className={`absolute touch-none ${place}`} />
        ))}
        {/* A mark in the corner, to show the window can be resized. */}
        <span aria-hidden className="pointer-events-none absolute bottom-0.5 right-0.5 h-2.5 w-2.5 border-b-2 border-r-2 border-muted" />
      </div>
    </div>
  );
}
