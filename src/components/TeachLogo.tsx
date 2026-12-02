/** Marking a broker's logo in the teach window: drag a box around it on the page, then save it. */
import { useEffect, useRef, useState } from 'react';
import { removeLogo, saveLogo } from '@/lib/brokerLogosDb';
import { logoSignature, type BrokerLogo, type LogoBox } from '@/lib/logoMatch';
import { grayPages } from '@/lib/rasterizePdf';

/** Smaller boxes are slips of the mouse. */
const SMALLEST = { w: 0.03, h: 0.01 };
const THUMBNAIL = 240;

export function useLogoMarking({
  active,
  broker,
  page,
  loadFile,
  onChanged,
}: {
  /** Whether the field being taught is the broker. */
  active: boolean;
  broker: string;
  page: { file: string; page: number } | undefined;
  loadFile: (name: string) => Promise<Uint8Array>;
  onChanged: () => Promise<void>;
}) {
  const [wanted, setWanted] = useState(false);
  const [box, setBox] = useState<LogoBox | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  /** The page image the box was drawn on, to cut the thumbnail from. */
  const picture = useRef<HTMLImageElement | null>(null);
  const on = active && wanted;
  const pageKey = page ? `${page.file}:${page.page}` : '';

  // A box belongs to the page it was drawn on.
  useEffect(() => setBox(null), [pageKey, active]);

  const run = async (work: () => Promise<string>) => {
    setBusy(true);
    setMessage(null);
    try {
      setMessage({ ok: true, text: await work() });
    } catch (err) {
      setMessage({ ok: false, text: err instanceof Error ? err.message : 'That did not work' });
    } finally {
      setBusy(false);
    }
  };

  const save = () =>
    run(async () => {
      if (!box || !page || !picture.current) throw new Error('Drag a box around the logo first.');
      const gray = (await grayPages(await loadFile(page.file), [page.page])).get(page.page);
      const signature = gray && logoSignature(gray, box);
      if (!signature) throw new Error('That area is nearly blank. Drag the box around the logo itself.');
      const img = picture.current;
      const [width, height] = [box.w * img.naturalWidth, box.h * img.naturalHeight];
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(Math.min(THUMBNAIL, width)));
      canvas.height = Math.max(1, Math.round((canvas.width * height) / width));
      canvas
        .getContext('2d')
        ?.drawImage(img, box.x * img.naturalWidth, box.y * img.naturalHeight, width, height, 0, 0, canvas.width, canvas.height);
      await saveLogo(broker, { box, signature, image: canvas.toDataURL('image/jpeg', 0.85) });
      await onChanged();
      setBox(null);
      setWanted(false);
      return 'Logo saved. Rate cons showing it now count as this broker.';
    });

  return {
    on,
    box,
    busy,
    message,
    picture,
    setBox,
    save,
    start: () => {
      setMessage(null);
      setWanted(true);
    },
    cancel: () => {
      setWanted(false);
      setBox(null);
    },
    remove: (id: number) =>
      run(async () => {
        await removeLogo(id);
        await onChanged();
        return 'Logo removed.';
      }),
  };
}

type Marking = ReturnType<typeof useLogoMarking>;

/** The broker's logo controls, under the broker field. */
export function LogoPanel({
  marking,
  logos,
  seen,
}: {
  marking: Marking;
  logos: BrokerLogo[];
  seen: { billed: boolean; broker: string } | undefined;
}) {
  const quiet = 'text-xs text-muted underline hover:text-red';
  return (
    <div className="mt-2 space-y-2 border-t border-border pt-2 text-xs">
      <div className="flex flex-wrap items-center gap-3">
        <span className={seen && !seen.billed ? 'text-red' : 'text-muted'}>
          {seen
            ? seen.billed
              ? '✓ This broker’s logo is on the rate con.'
              : `The logo on this rate con is ${seen.broker}’s.`
            : 'No name on the page? Mark the logo instead.'}
        </span>
        {marking.on ? (
          <>
            <span className="text-ink">Drag a box around the logo.</span>
            <button
              type="button"
              disabled={!marking.box || marking.busy}
              onClick={() => void marking.save()}
              className="btn-primary px-3 py-1.5 text-xs"
            >
              {marking.busy ? 'Saving…' : 'Save logo'}
            </button>
            <button type="button" onClick={marking.cancel} className={quiet}>
              Cancel
            </button>
          </>
        ) : (
          <button type="button" onClick={marking.start} className="border border-border bg-panel px-3 py-1.5 text-accent hover:border-accent">
            Mark logo
          </button>
        )}
      </div>
      {logos.length > 0 && (
        <ul className="flex flex-wrap gap-2" aria-label="Saved logos">
          {logos.map((logo) => (
            <li key={logo.id} className="flex items-center gap-2 border border-border bg-panel p-1">
              <img src={logo.image} alt={`Saved logo of ${logo.brokerName}`} className="h-8 max-w-[120px] bg-white object-contain" />
              <button type="button" disabled={marking.busy} onClick={() => void marking.remove(logo.id)} className={quiet}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      {marking.message && <div className={marking.message.ok ? 'text-green' : 'text-red'}>{marking.message.text}</div>}
    </div>
  );
}

/** Laid over the page image while marking: drag to draw the box. */
export function LogoMarker({ marking }: { marking: Marking }) {
  return <BoxMarker on={marking.on} box={marking.box} onBox={marking.setBox} picture={marking.picture} />;
}

/**
 * Laid over the page image: drag to draw a box, kept as fractions of the page. `others` are boxes drawn before,
 * shown fainter. Used for logos and for areas holding stops.
 */
export function BoxMarker({
  on,
  box,
  onBox,
  picture,
  others = [],
}: {
  on: boolean;
  box: LogoBox | null;
  onBox: (box: LogoBox | null) => void;
  picture?: { current: HTMLImageElement | null };
  others?: LogoBox[];
}) {
  const from = useRef<{ x: number; y: number } | null>(null);
  const [drawing, setDrawing] = useState<LogoBox | null>(null);
  if (!on) return null;
  const point = (e: React.PointerEvent<HTMLDivElement>) => {
    const area = e.currentTarget.getBoundingClientRect();
    const share = (value: number) => Math.max(0, Math.min(1, value));
    return { x: share((e.clientX - area.left) / area.width), y: share((e.clientY - area.top) / area.height) };
  };
  const between = (a: { x: number; y: number }, b: { x: number; y: number }): LogoBox => ({
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    w: Math.abs(a.x - b.x),
    h: Math.abs(a.y - b.y),
  });
  const shown = drawing ?? box;
  return (
    <div
      data-logo-marker
      className="absolute inset-0 cursor-crosshair touch-none"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        if (picture) picture.current = e.currentTarget.parentElement?.querySelector('img') ?? null;
        from.current = point(e);
        onBox(null);
      }}
      onPointerMove={(e) => {
        if (from.current) setDrawing(between(from.current, point(e)));
      }}
      onPointerUp={(e) => {
        if (!from.current) return;
        const made = between(from.current, point(e));
        from.current = null;
        setDrawing(null);
        onBox(made.w >= SMALLEST.w && made.h >= SMALLEST.h ? made : null);
      }}
      onPointerCancel={() => {
        from.current = null;
        setDrawing(null);
      }}
    >
      {others.map((o, i) => (
        <div
          key={i}
          className="pointer-events-none absolute border-2 border-dashed border-[#2563eb] bg-[#3b82f6]/10"
          style={{ left: `${o.x * 100}%`, top: `${o.y * 100}%`, width: `${o.w * 100}%`, height: `${o.h * 100}%` }}
        />
      ))}
      {shown && (
        <div
          className="pointer-events-none absolute border-2 border-[#2563eb] bg-[#3b82f6]/20"
          style={{ left: `${shown.x * 100}%`, top: `${shown.y * 100}%`, width: `${shown.w * 100}%`, height: `${shown.h * 100}%` }}
        />
      )}
    </div>
  );
}
