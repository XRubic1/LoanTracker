import { BrandLogo, BrandWordmark } from '@/components/BrandLogo';
import { ThemeToggle } from '@/components/ThemeToggle';
import { TopProgress } from '@/components/v2/TopProgress';
import { setUiV2 } from '@/lib/uiV2';

interface V2HeaderProps {
  title: string;
  subtitle?: string;
  loading: boolean;
  onSignOut?: () => void;
  notifications?: React.ReactNode;
}

/** Glossy elevated header for the new look. */
export function V2Header({ title, subtitle, loading, onSignOut, notifications }: V2HeaderProps) {
  return (
    <header className="v2-header">
      <TopProgress active={loading} />
      <div className="flex items-center gap-4 min-w-0">
        <span className="v2-header__brand">
          <BrandLogo size="xs" />
          <BrandWordmark className="text-[14px] font-semibold text-ink truncate" />
        </span>
        <span className="v2-header__sep" aria-hidden />
        <div className="min-w-0">
          <div className="text-[14px] font-semibold text-ink leading-tight truncate">{title}</div>
          {subtitle && <div className="text-[11px] text-muted leading-tight truncate">{subtitle}</div>}
        </div>
      </div>
      <div className="flex items-center gap-2 flex-shrink-0">
        {notifications}
        <button
          type="button"
          className="v2-pill-btn"
          onClick={() => setUiV2(false)}
          title="Switch back to the classic look"
        >
          Classic look
        </button>
        <ThemeToggle />
        {onSignOut && (
          <button type="button" className="v2-pill-btn" onClick={onSignOut}>
            Sign out
          </button>
        )}
      </div>
    </header>
  );
}
