/** Black-and-white line icons for the Daily summary (24px grid, 1.75 stroke, currentColor): same look as the Super Admin dashboard set. */
export type SummaryIconName =
  | 'alert'
  | 'claim'
  | 'chargeback'
  | 'phone'
  | 'clock'
  | 'paper'
  | 'ban'
  | 'refresh'
  | 'chevron'
  | 'check'
  | 'down'
  | 'broker'
  | 'user'
  | 'spark'
  | 'wallet';

const PATHS: Record<SummaryIconName, React.ReactNode> = {
  alert: (
    <>
      <path d="M12 3.5 2.5 20h19L12 3.5Z" />
      <path d="M12 10v5M12 17.8v.2" />
    </>
  ),
  claim: (
    <>
      <path d="M6 3.5h8l4 4V20.5H6Z" />
      <path d="M14 3.5v4h4M9.5 12.5h5M9.5 16h5" />
    </>
  ),
  chargeback: (
    <>
      <path d="M9 6 4 11l5 5" />
      <path d="M4 11h10.5a5 5 0 0 1 0 10H11" />
    </>
  ),
  phone: <path d="M5 4h4l1.5 4-2.2 1.4a11 11 0 0 0 5.3 5.3L15 12.500l4 1.500v4a2 2 0 0 1-2 2A14 14 0 0 1 3 6a2 2 0 0 1 2-2Z" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.500V12l3 2" />
    </>
  ),
  paper: (
    <>
      <path d="M7 3.500h10v17H7Z" />
      <path d="m9.500 9 5 5M14.500 9l-5 5" />
    </>
  ),
  ban: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="m6 6 12 12" />
    </>
  ),
  refresh: (
    <>
      <path d="M20 11A8 8 0 0 0 5.500 7M4 4v4h4" />
      <path d="M4 13a8 8 0 0 0 14.500 4M20 20v-4h-4" />
    </>
  ),
  chevron: <path d="m9 6 6 6-6 6" />,
  check: <path d="m5 12.500 4.500 4.500L19 7.500" />,
  down: <path d="m4 7 6 6 4-4 6 6M20 15v-4M20 15h-4" />,
  broker: (
    <>
      <path d="M4 20V9l8-5 8 5v11Z" />
      <path d="M9.500 20v-6h5v6" />
    </>
  ),
  user: (
    <>
      <circle cx="12" cy="8" r="3.500" />
      <path d="M5 20c0-3.600 3-6 7-6s7 2.400 7 6" />
    </>
  ),
  spark: (
    <>
      <path d="M12 3.5 13.8 9l5.700 1.800L13.800 12.600 12 18.500 10.200 12.600 4.500 10.800 10.200 9Z" />
      <path d="M19 3v3M17.500 4.500h3" />
    </>
  ),
  wallet: (
    <>
      <path d="M3.500 7.500A2.500 2.500 0 0 1 6 5h12.500v3" />
      <rect x="3.500" y="8" width="17" height="11.500" rx="2" />
      <circle cx="16.500" cy="13.800" r="1" />
    </>
  ),
};

export function SummaryIcon({ name, className = 'h-4 w-4' }: { name: SummaryIconName; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" className={`shrink-0 ${className}`} aria-hidden="true">
      {PATHS[name]}
    </svg>
  );
}
