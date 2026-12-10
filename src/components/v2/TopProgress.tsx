import { useEffect, useRef, useState } from 'react';

/**
 * Slim top progress bar tied to a real loading flag.
 * Starts when `active` turns on, creeps toward (never reaching) 90%, snaps to 100% when `active` turns off,
 * then fades out and resets. Timers live in refs and are cleared on every change, so it always finishes.
 */
export function TopProgress({ active }: { active: boolean }) {
  const [pct, setPct] = useState(0);
  const [visible, setVisible] = useState(false);
  const value = useRef(0);
  const timers = useRef<number[]>([]);

  useEffect(() => {
    const clear = () => {
      timers.current.forEach((t) => window.clearTimeout(t));
      timers.current = [];
    };
    const set = (n: number) => {
      value.current = n;
      setPct(n);
    };
    clear();
    if (active) {
      setVisible(true);
      set(8);
      const tick = () => {
        set(value.current + (90 - value.current) * 0.12);
        timers.current.push(window.setTimeout(tick, 350));
      };
      timers.current.push(window.setTimeout(tick, 250));
    } else if (value.current > 0) {
      set(100);
      timers.current.push(window.setTimeout(() => setVisible(false), 350));
      timers.current.push(window.setTimeout(() => set(0), 700));
    }
    return clear;
  }, [active]);

  return (
    <div className="v2-progress" data-visible={visible ? '1' : '0'} role="progressbar" aria-hidden={!visible} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)}>
      <div className="v2-progress__bar" style={{ transform: `scaleX(${pct / 100})` }} />
    </div>
  );
}
