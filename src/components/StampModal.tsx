import { useEffect, useRef, useState } from 'react';
import { Modal } from '@/components/Modal';
import { rasterizePdf } from '@/lib/rasterizePdf';
import { clampPlacement, MIN_STAMP_WIDTH, stampImage, type StampPlacement } from '@/lib/stamp';

const buttonClass = 'rounded-lg border border-border px-3 py-1 text-xs text-accent hover:border-accent';

/** The first page as a picture, with its shape (height over width). */
interface Preview {
  url: string;
  ratio: number;
}

/**
 * Shows page one of the packet with the stamp on it. Drag the stamp to move it, drag its corner (or use
 * the slider) to resize it. Give it key={invoice.invoiceKey} so each invoice gets its own preview.
 */
export function StampModal({
  title,
  initialPlacement,
  loadPacket,
  onConfirm,
  onCancel,
}: {
  title: string;
  initialPlacement: StampPlacement;
  /** The packet without a stamp. */
  loadPacket: () => Promise<Blob>;
  /** Called with where the stamp was left. */
  onConfirm: (placement: StampPlacement) => void;
  onCancel: () => void;
}) {
  const [placement, onPlacement] = useState(initialPlacement);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [stamp] = useState(stampImage);
  const page = useRef<HTMLDivElement>(null);
  const drag = useRef<{ mode: 'move' | 'resize'; x: number; y: number; start: StampPlacement } | null>(null);
  // The latest loader, so a re-render of the page does not fetch the documents again.
  const loader = useRef(loadPacket);
  loader.current = loadPacket;

  useEffect(() => {
    let cancelled = false;
    let url: string | null = null;
    setPreview(null);
    setPreviewError(null);
    (async () => {
      const blob = await loader.current();
      const [first] = await rasterizePdf(new Uint8Array(await blob.arrayBuffer()), 1);
      if (cancelled) return;
      url = URL.createObjectURL(new Blob([first.jpeg], { type: 'image/jpeg' }));
      setPreview({ url, ratio: first.height / first.width });
    })().catch((err) => {
      if (!cancelled) setPreviewError(err instanceof Error ? err.message : 'Could not show the page');
    });
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [attempt]);

  /** The stamp's height over width, measured in page fractions. */
  const heightPerWidth = preview ? stamp.ratio / preview.ratio : 0;
  const shown = heightPerWidth ? clampPlacement(placement, heightPerWidth) : placement;

  const start = (mode: 'move' | 'resize') => (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { mode, x: e.clientX, y: e.clientY, start: shown };
  };

  const move = (e: React.PointerEvent) => {
    const active = drag.current;
    const area = page.current?.getBoundingClientRect();
    if (!active || !area || !heightPerWidth) return;
    const dx = (e.clientX - active.x) / area.width;
    const dy = (e.clientY - active.y) / area.height;
    const next =
      active.mode === 'move'
        ? { ...active.start, x: active.start.x + dx, y: active.start.y + dy }
        : // Resizing keeps the top-left corner where it is, so it stops at the page edge.
          {
            ...active.start,
            width: Math.min(
              active.start.width + dx,
              1 - active.start.x,
              (1 - active.start.y) / heightPerWidth
            ),
          };
    onPlacement(clampPlacement(next, heightPerWidth));
  };

  const stop = () => {
    drag.current = null;
  };

  /** Arrow keys nudge the stamp for fine placement. */
  const nudge = (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 0.02 : 0.004;
    const delta: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const d = delta[e.key];
    if (!d || !heightPerWidth) return;
    e.preventDefault();
    onPlacement(clampPlacement({ ...shown, x: shown.x + d[0], y: shown.y + d[1] }, heightPerWidth));
  };

  return (
    <Modal
      open
      // A click beside the popup does nothing, so a placement is not lost by accident.
      onClose={() => {}}
      title={title}
      panelClassName="panel-surface rounded-xl p-5 w-[640px] max-w-[95vw] max-h-[95vh] overflow-y-auto"
    >
      <div className="space-y-3">
        {previewError ? (
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-sm text-red">Could not show the first page: {previewError}</p>
            <button type="button" onClick={() => setAttempt((n) => n + 1)} className={buttonClass}>
              Try again
            </button>
          </div>
        ) : !preview ? (
          <p className="py-10 text-center text-sm text-muted">Loading the first page…</p>
        ) : (
          <>
            <p className="text-xs text-muted">Page 1 only. Drag the stamp to move it and drag its corner to resize it.</p>
            {/* Narrow enough for the whole page to fit the height of the screen. */}
            <div
              ref={page}
              className="relative mx-auto select-none border border-border bg-white"
              style={{ width: `min(100%, calc(62vh / ${preview.ratio}))` }}
            >
              <img src={preview.url} alt="First page of the invoice" draggable={false} className="block w-full" />
              <div
                tabIndex={0}
                role="group"
                aria-label="Stamp. Use the arrow keys to move it."
                onPointerDown={start('move')}
                onPointerMove={move}
                onPointerUp={stop}
                onPointerCancel={stop}
                onKeyDown={nudge}
                className="absolute cursor-move touch-none outline outline-1 outline-dashed outline-blue-500"
                style={{
                  left: `${shown.x * 100}%`,
                  top: `${shown.y * 100}%`,
                  width: `${shown.width * 100}%`,
                }}
              >
                <img src={stamp.dataUrl} alt="" draggable={false} className="block w-full" />
                <span
                  onPointerDown={start('resize')}
                  onPointerMove={move}
                  onPointerUp={stop}
                  onPointerCancel={stop}
                  className="absolute -bottom-2 -right-2 h-4 w-4 cursor-nwse-resize touch-none rounded-full border-2 border-white bg-blue-500"
                />
              </div>
            </div>
          </>
        )}
        <div className="flex flex-wrap items-center justify-end gap-3">
          {preview && (
            <label className="mr-auto flex items-center gap-2 text-xs text-muted">
              Stamp size
              <input
                type="range"
                min={MIN_STAMP_WIDTH}
                max={1}
                step={0.01}
                value={shown.width}
                onChange={(e) =>
                  onPlacement(clampPlacement({ ...shown, width: Number(e.target.value) }, heightPerWidth))
                }
              />
            </label>
          )}
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg border border-border px-4 py-2 text-sm text-muted2 hover:border-accent hover:text-accent"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!preview}
            onClick={() => onConfirm(shown)}
            className="rounded-lg btn-primary px-5 py-2 text-sm disabled:opacity-60"
          >
            Confirm stamp
          </button>
        </div>
      </div>
    </Modal>
  );
}
