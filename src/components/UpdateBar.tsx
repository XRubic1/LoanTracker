import { useEffect, useState } from 'react';

const CHECK_MS = 5 * 60 * 1000;

/** A bar with a Refresh button, shown once a newer version of the app has been deployed. */
export function UpdateBar({ current = __BUILD_ID__, enabled = !import.meta.env.DEV }: { current?: string; enabled?: boolean }) {
  const [stale, setStale] = useState(false);

  useEffect(() => {
    if (!enabled || stale) return;
    const check = async () => {
      try {
        const res = await fetch(`${import.meta.env.BASE_URL}version.json?t=${Date.now()}`, { cache: 'no-store' });
        if (!res.ok) return;
        const { id } = (await res.json()) as { id?: string };
        if (id && id !== current) setStale(true);
      } catch {
        /* offline or mid-deploy: try again next time */
      }
    };
    const onVisible = () => document.visibilityState === 'visible' && void check();
    void check();
    const timer = window.setInterval(() => void check(), CHECK_MS);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [current, enabled, stale]);

  if (!stale) return null;
  return (
    <div
      className="fixed bottom-4 left-1/2 z-[300] flex -translate-x-1/2 items-center gap-3 whitespace-nowrap rounded-[12px] border border-border bg-panel py-2 pl-4 pr-2 shadow-2xl"
      role="status"
    >
      <span className="text-[13px] font-medium text-ink">A new update is ready</span>
      <button type="button" onClick={() => window.location.reload()} className="btn-primary rounded-[8px] px-3.5 py-1.5 text-xs font-medium">
        Refresh
      </button>
    </div>
  );
}
