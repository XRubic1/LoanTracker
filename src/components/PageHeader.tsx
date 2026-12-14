import { type ReactNode } from 'react';
import { useUiV2 } from '@/lib/uiV2';

/**
 * A tab's title with its buttons. The new look already shows the title in the top bar, so there only the
 * buttons stay. `className` is the classic look's wrapper.
 */
export function PageHeader({ title, className = 'page-header', children }: { title: string; className?: string; children?: ReactNode }) {
  const [v2] = useUiV2();
  if (v2) return children ? <div className="v2-toolbar v2-toolbar--end">{children}</div> : null;
  return (
    <div className={className}>
      <h1 className="page-title">{title}</h1>
      {children}
    </div>
  );
}
