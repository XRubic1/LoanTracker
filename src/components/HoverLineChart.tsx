/** A line chart (the SVG from lineChartSvg) that shows a dot and the balance of the day under the mouse. */
import { useMemo, useRef, useState } from 'react';
import { lineChartScale, type Point } from '@/lib/clientTrend';

export function HoverLineChart({ svg, points, limit }: { svg: string; points: Point[]; limit?: number | null }) {
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<number | null>(null);
  const scale = useMemo(() => (points.length > 1 ? lineChartScale(points, limit) : null), [points, limit]);

  const move = (e: React.MouseEvent) => {
    if (!scale || !box.current) return;
    const rect = box.current.getBoundingClientRect();
    const sx = ((e.clientX - rect.left) / rect.width) * scale.width;
    const i = Math.round(((sx - scale.left) / scale.inner) * (points.length - 1));
    setAt(Math.min(points.length - 1, Math.max(0, i)));
  };

  const p = at == null ? null : points[at];
  const cx = at == null || !scale ? 0 : scale.x(at);
  const cy = p == null || !scale ? 0 : scale.y(p.value);
  const used = p && limit && limit > 0 ? (p.value / limit) * 100 : null;

  return (
    <div ref={box} className="relative text-ink" onMouseMove={move} onMouseLeave={() => setAt(null)}>
      <div dangerouslySetInnerHTML={{ __html: svg }} />
      {scale && p && (
        <>
          <svg viewBox={`0 0 ${scale.width} ${scale.height}`} className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true">
            <line x1={cx} x2={cx} y1={cy} y2={scale.height - 34} stroke="currentColor" strokeOpacity="0.35" strokeWidth="1" />
            <circle cx={cx} cy={cy} r="6" fill="#3b6ef0" opacity="0.25" />
            <circle cx={cx} cy={cy} r="3.5" fill="#3b6ef0" stroke="white" strokeWidth="1.2" />
          </svg>
          <div
            className="pointer-events-none absolute z-10 whitespace-nowrap rounded-lg bg-panel px-2 py-1 text-[11px] shadow-[0_0_0_1px_var(--v2-line,var(--color-border)),0_6px_16px_-6px_rgba(0,0,0,0.5)]"
            style={{ left: `${(cx / scale.width) * 100}%`, top: `${(cy / scale.height) * 100}%`, transform: `translate(${cx / scale.width > 0.8 ? '-100%' : cx / scale.width < 0.2 ? '0%' : '-50%'}, calc(-100% - 12px))` }}
          >
            <span className="text-muted">{p.label}</span> <span className="font-semibold tabular-nums text-ink">${Math.round(p.value).toLocaleString('en-US')}</span>
            {used != null && <span className="text-muted"> · {used.toFixed(0)}% of limit</span>}
          </div>
        </>
      )}
    </div>
  );
}
