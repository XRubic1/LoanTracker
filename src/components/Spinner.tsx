import './Spinner.css';

interface SpinnerProps {
  /** Pixel size of the icon. */
  size?: number;
  label?: string;
  className?: string;
}

/**
 * OpsDesk loading icon: the three layered bars of the logo rise one after another inside a ring
 * with a gradient arc that spins around them. Colours follow the theme accent.
 */
export function Spinner({ size = 48, label, className = '' }: SpinnerProps) {
  return (
    <span className={`od-spinner ${className}`} role="status" aria-label={label ?? 'Loading'} style={{ width: size, height: size }}>
      <svg viewBox="0 0 48 48" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden>
        <defs>
          <linearGradient id="od-spin-grad" x1="4" y1="4" x2="44" y2="44" gradientUnits="userSpaceOnUse">
            <stop offset="0" stopColor="currentColor" stopOpacity="0" />
            <stop offset="1" stopColor="currentColor" />
          </linearGradient>
        </defs>
        <circle cx="24" cy="24" r="21" stroke="currentColor" strokeOpacity="0.12" strokeWidth="3" />
        <circle className="od-spinner__arc" cx="24" cy="24" r="21" stroke="url(#od-spin-grad)" strokeWidth="3" strokeLinecap="round" strokeDasharray="60 132" />
        <rect className="od-spinner__bar od-spinner__bar--3" x="14" y="28" width="20" height="4" rx="2" fill="currentColor" />
        <rect className="od-spinner__bar od-spinner__bar--2" x="14" y="22" width="15" height="4" rx="2" fill="currentColor" />
        <rect className="od-spinner__bar od-spinner__bar--1" x="14" y="16" width="10" height="4" rx="2" fill="currentColor" />
      </svg>
    </span>
  );
}
