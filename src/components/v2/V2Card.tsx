/** Building blocks of the new look, shared by the Overview and the other tabs. Styles: styles/ui-v2.css. */
import { type ReactNode } from 'react';
import { useUiV2 } from '@/lib/uiV2';

/** The one card shell: title + count on the left, optional action on the right. */
export function V2Card({ title, count, action, children, className = '' }: { title?: string; count?: number | string; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`v2-card ${className}`}>
      {(title != null || count !== undefined || action) && (
        <header className="v2-card__head">
          {title != null && <h2>{title}</h2>}
          {count !== undefined && <span className="v2-count">{count}</span>}
          {action && <div className="v2-card__action">{action}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

export function Stat({ label, value, sub, tone = 'ink', valueClassName }: { label: string; value: ReactNode; sub: string; tone?: 'ink' | 'amber' | 'orange' | 'red'; valueClassName?: string }) {
  return (
    <div className="v2-stat">
      <div className="v2-stat__label">{label}</div>
      <div className={`v2-stat__value v2-tone--${tone}`}>
        {valueClassName ? <span className={valueClassName}>{value}</span> : value}
      </div>
      <div className="v2-stat__sub">{sub}</div>
    </div>
  );
}

/** A tab's content: spaced like the Overview in the new look, nothing added in the classic one. */
export function V2Page({ children }: { children: ReactNode }) {
  const [v2] = useUiV2();
  return v2 ? <div className="v2-page">{children}</div> : <>{children}</>;
}
