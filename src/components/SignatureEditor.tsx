import { useEffect, useRef, useState } from 'react';
import {
  applyLogo,
  readSignatureFile,
  sanitizeSignature,
  saveLogo,
  saveSignatureHtml,
  type SignatureLogo,
} from '@/lib/signature';

const labelClass = 'mb-1 block text-[10px] font-medium uppercase tracking-widest text-label';
const buttonClass = 'rounded-lg border border-border px-3 py-1 text-xs text-accent hover:border-accent';

/** Pictures are stored at most this wide: sharp at normal sizes, small enough to keep in the browser. */
const STORED_WIDTH = 800;
const DEFAULT_WIDTH = 390;

/** Any picture the browser can open, as a PNG (keeping transparency) no wider than STORED_WIDTH. */
async function toLogo(file: Blob): Promise<SignatureLogo> {
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, STORED_WIDTH / bitmap.width);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('No canvas');
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return { dataUrl: canvas.toDataURL('image/png'), width: Math.min(DEFAULT_WIDTH, canvas.width) };
  } finally {
    bitmap.close();
  }
}

/**
 * The signature added under every draft, kept with its formatting. Paste it from Outlook or import
 * Outlook's signature file, then add the logo. It is shown on white, as the recipient sees it.
 */
export function SignatureEditor({
  initialHtml,
  logo,
  onHtml,
  onLogo,
}: {
  initialHtml: string;
  logo: SignatureLogo | null;
  onHtml: (html: string) => void;
  onLogo: (logo: SignatureLogo | null) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const logoInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [empty, setEmpty] = useState(!initialHtml);

  // The box is filled once and then edited in place; React must not rewrite it while someone types.
  useEffect(() => {
    if (box.current) box.current.innerHTML = initialHtml;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (box.current && (logo || box.current.querySelector('img[data-logo]'))) applyLogo(box.current, logo);
  }, [logo]);

  const store = () => {
    const element = box.current;
    if (!element) return;
    // The logo is stored on its own; the signature only remembers where it goes.
    const copy = element.cloneNode(true) as HTMLDivElement;
    copy.querySelectorAll('img[data-logo]').forEach((img) => img.removeAttribute('src'));
    const html = copy.innerHTML;
    setEmpty(!copy.textContent?.trim() && !copy.querySelector('img'));
    onHtml(html);
    if (!saveSignatureHtml(html)) setProblem('The signature could not be saved in this browser.');
  };

  const replace = (html: string) => {
    if (!box.current) return;
    setProblem(null);
    box.current.innerHTML = sanitizeSignature(html);
    if (logo) applyLogo(box.current, logo);
    store();
  };

  const keepLogo = (next: SignatureLogo | null) => {
    setProblem(saveLogo(next) ? null : 'The logo could not be saved in this browser; add it again next time.');
    if (box.current) {
      applyLogo(box.current, next);
      // Removing the logo also removes the spot it was added to.
      if (!next) box.current.querySelectorAll('img[data-logo]').forEach((img) => img.removeAttribute('src'));
    }
    onLogo(next);
    store();
  };

  const addLogo = async (file: Blob) => {
    try {
      keepLogo(await toLogo(file));
    } catch {
      setProblem('That picture could not be opened. Use a PNG, JPG or GIF.');
    }
  };

  const missingLogo = !logo && Boolean(box.current?.querySelector('img[data-logo]'));

  return (
    <div>
      <label className={labelClass}>Signature (saved on this computer)</label>
      <div
        ref={box}
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        aria-label="Email signature"
        onInput={store}
        onPaste={(e) => {
          const html = e.clipboardData.getData('text/html');
          const picture = [...e.clipboardData.files].find((f) => f.type.startsWith('image/'));
          if (html) {
            // A formatted paste is a whole signature, so it takes the place of what was there.
            e.preventDefault();
            replace(html);
          } else if (picture) {
            e.preventDefault();
            void addLogo(picture);
          }
        }}
        className="max-h-96 min-h-[90px] overflow-auto rounded-lg border border-border bg-white px-3 py-2 text-[13px] text-black outline-none focus:border-accent"
      />
      {empty && (
        <p className="mt-1 text-xs text-muted">
          Copy your signature in Outlook and paste it here, or import Outlook's signature file.
        </p>
      )}
      {missingLogo && <p className="mt-1 text-xs text-red">Your signature has a picture. Click “Add logo” to fill it in.</p>}
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <button type="button" onClick={() => fileInput.current?.click()} className={buttonClass}>
          Import signature file
        </button>
        <button type="button" onClick={() => logoInput.current?.click()} className={buttonClass}>
          {logo ? 'Change logo' : 'Add logo'}
        </button>
        {logo && (
          <>
            <label className="flex items-center gap-2 text-xs text-muted">
              Logo size
              <input
                type="range"
                min={60}
                max={600}
                step={10}
                value={logo.width}
                onChange={(e) => keepLogo({ ...logo, width: Number(e.target.value) })}
              />
            </label>
            <button type="button" onClick={() => keepLogo(null)} className="text-xs text-muted hover:text-red">
              Remove logo
            </button>
          </>
        )}
        {!empty && (
          <button
            type="button"
            onClick={() => replace('')}
            className="text-xs text-muted hover:text-red"
          >
            Clear signature
          </button>
        )}
        <input
          ref={fileInput}
          type="file"
          accept=".htm,.html,text/html"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void readSignatureFile(file).then(replace, () => setProblem('That file could not be read.'));
          }}
        />
        <input
          ref={logoInput}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void addLogo(file);
          }}
        />
      </div>
      {problem && <p className="mt-1 text-xs text-red">{problem}</p>}
    </div>
  );
}
