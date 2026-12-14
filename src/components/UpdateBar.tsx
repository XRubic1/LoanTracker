import { useEffect, useState } from 'react';
import { updateKind, type PublishedVersion, type UpdateKind } from '@/lib/updateCheck';

const CHECK_MS = 2 * 60 * 1000;
/** Time to finish typing before an urgent update reloads the page. */
const COUNTDOWN = 30;
const TRIED_KEY = 'loan-tracker-auto-refreshed';

/** A newer version was deployed: a Refresh button, or for an urgent one a countdown and an automatic reload. */
export function UpdateBar({ current = __BUILD_ID__, enabled = !import.meta.env.DEV }: { current?: string; enabled?: boolean }) {
  const [found, setFound] = useState<{ kind: UpdateKind; id: string }>({ kind: 'none', id: '' });
  const [left, setLeft] = useState(COUNTDOWN);

  useEffect(() => {
    if (!enabled || found.kind === 'urgent') return;
    const check = async () => {
      try {
        const res = await fetch(`${import.meta.env.BASE_URL}version.json?t=${Date.now()}`, { cache: 'no-store' });
        if (!res.ok) return;
        const published = (await res.json()) as PublishedVersion;
        let kind = updateKind(current, published);
        // Reload by itself only once per version, so a stale cached page can never loop.
        if (kind === 'urgent' && sessionStorage.getItem(TRIED_KEY) === published.id) kind = 'normal';
        if (kind !== 'none') setFound({ kind, id: published.id! });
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
  }, [current, enabled, found.kind]);

  const urgent = found.kind === 'urgent';
  useEffect(() => {
    if (!urgent) return;
    const end = Date.now() + COUNTDOWN * 1000;
    const timer = window.setInterval(() => {
      const seconds = Math.max(0, Math.ceil((end - Date.now()) / 1000));
      setLeft(seconds);
      if (seconds > 0) return;
      window.clearInterval(timer);
      sessionStorage.setItem(TRIED_KEY, found.id);
      window.location.reload();
    }, 500);
    return () => window.clearInterval(timer);
  }, [urgent, found.id]);

  if (found.kind === 'none') return null;
  return (
    <div
      className="fixed bottom-4 left-1/2 z-[300] flex -translate-x-1/2 items-center gap-3 whitespace-nowrap rounded-[12px] border border-border bg-panel py-2 pl-4 pr-2 shadow-2xl"
      role={urgent ? 'alert' : 'status'}
    >
      <span className={`text-[13px] font-medium ${urgent ? 'text-red' : 'text-ink'}`}>
        {urgent ? `Urgent update: refreshing in ${left}s` : 'A new update is ready'}
      </span>
      <button
        type="button"
        onClick={() => {
          if (urgent) sessionStorage.setItem(TRIED_KEY, found.id);
          window.location.reload();
        }}
        className="btn-primary rounded-[8px] px-3.5 py-1.5 text-xs font-medium"
      >
        {urgent ? 'Refresh now' : 'Refresh'}
      </button>
    </div>
  );
}
