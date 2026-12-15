import { createPortal } from 'react-dom';
import { Icon } from '@/components/modalParts';

/**
 * Shown on the page itself, not inside the part of the page that opened it: a popup drawn inside an animated or
 * clipped block is sized and blurred to that block only. Without a document (a server render) it is drawn in place.
 */
export function onWholePage(node: React.ReactNode): React.ReactNode {
  return typeof document === 'undefined' ? node : createPortal(node, document.body);
}

interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  /** Optional panel width classes (defaults to compact dialog). */
  panelClassName?: string;
  /** A line under the title (a few words, or small chips). */
  subtitle?: React.ReactNode;
}

export function Modal({ open, onClose, title, children, panelClassName, subtitle }: ModalProps) {
  if (!open) return null;
  return onWholePage(
    <div
      className="popup fixed inset-0 bg-black/60 backdrop-blur-sm z-[100] flex items-center justify-center p-3"
      onClick={(e) => e.target === e.currentTarget && onClose()}
      role="dialog"
      aria-modal="true"
      aria-labelledby="modal-title"
    >
      <div
        className={
          // A tall popup scrolls inside the window instead of running off the bottom of the screen.
          panelClassName ?? 'panel-surface rounded-2xl p-5 w-[440px] max-w-[95vw] max-h-[92vh] overflow-y-auto scrollable'
        }
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 id="modal-title" className="truncate text-[15px] font-semibold tracking-tight text-ink">
              {title}
            </h3>
            {subtitle && <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[12px] text-muted2">{subtitle}</div>}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            title="Close"
            className="-mr-1 -mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-[var(--color-row-hover)] hover:text-ink"
          >
            <Icon.x />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
