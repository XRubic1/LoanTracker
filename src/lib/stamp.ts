/** TRU Funding's notice of assignment stamp, placed on the first page of an invoice packet. */
import { degrees, PDFDocument } from 'pdf-lib';

/**
 * Where the stamp sits on the page as the reader sees it, in fractions of the page: `x` and `y` are its
 * top-left corner, `width` its width. Its height follows from the stamp's own shape.
 */
export interface StampPlacement {
  x: number;
  y: number;
  width: number;
}

export interface StampImage {
  /** PNG with a white background. */
  dataUrl: string;
  /** Height divided by width. */
  ratio: number;
}

export const DEFAULT_PLACEMENT: StampPlacement = { x: 0.2, y: 0.6, width: 0.6 };
export const MIN_STAMP_WIDTH = 0.1;

/** The stamp's wording and spacing. These are remittance instructions: change them with care. */
const LINES: readonly { text: string; bold?: boolean }[] = [
  { text: 'PLEASE NOTE', bold: true },
  { text: 'The  right  to  payment  under  this  invoice  has  been  assigned  to' },
  { text: 'TRU  Funding,  LLC  (TRU)' },
  { text: 'Remittances  to  other  than  TRU  do  not  constitute  payment  of  this  invoice.' },
  { text: 'TRU must  be  given  notifications  of any  claims,  agreements  or  merchandise' },
  { text: 'returns   which  would  affect  the  payment  on  the  due  date.' },
  { text: '' },
  { text: 'TRU Funding, LLC', bold: true },
  { text: 'PO Box 850910' },
  { text: 'Minneapolis, MN 55485-0910' },
  { text: 'or' },
  { text: 'For  remittance  via    ACH  or  Wire' },
  { text: 'Account  name:  TRU  FUNDING  LLC      Account  Number:  4941701385' },
  { text: 'Bank  Name:  Wells Fargo Bank, Routing Number: 121000248' },
  { text: 'remitt@trufunding.net' },
  { text: 'Tel:  866-706-0919  or  708-585-5377' },
];

/** Drawn large, so it stays sharp when printed. */
const FONT_SIZE = 44;
const LINE_HEIGHT = Math.round(FONT_SIZE * 1.6);

let drawn: StampImage | null = null;

/** The stamp as a picture with centred lines. Needs a browser. */
export function stampImage(): StampImage {
  if (drawn) return drawn;
  const font = (bold?: boolean) => `${bold ? 'bold ' : ''}${FONT_SIZE}px Calibri, Carlito, Arial, sans-serif`;
  const canvas = document.createElement('canvas');
  const measure = canvas.getContext('2d');
  if (!measure) throw new Error('No canvas');
  const widest = Math.max(
    ...LINES.map((line) => {
      measure.font = font(line.bold);
      return measure.measureText(line.text).width;
    })
  );
  canvas.width = Math.ceil(widest) + FONT_SIZE;
  canvas.height = LINES.length * LINE_HEIGHT + FONT_SIZE / 2;
  const ctx = canvas.getContext('2d')!;
  // White background, so the stamp stays readable over whatever is printed under it.
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#000000';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  LINES.forEach((line, i) => {
    ctx.font = font(line.bold);
    ctx.fillText(line.text, canvas.width / 2, FONT_SIZE / 4 + LINE_HEIGHT * (i + 0.5));
  });
  drawn = { dataUrl: canvas.toDataURL('image/png'), ratio: canvas.height / canvas.width };
  return drawn;
}

/** Keep the whole stamp on the page. `heightPerWidth` is its height over width, in page fractions. */
export function clampPlacement(p: StampPlacement, heightPerWidth: number): StampPlacement {
  const limit = (value: number, low: number, high: number) => Math.min(Math.max(value, low), Math.max(low, high));
  const width = limit(p.width, MIN_STAMP_WIDTH, Math.min(1, 1 / heightPerWidth));
  return { width, x: limit(p.x, 0, 1 - width), y: limit(p.y, 0, 1 - width * heightPerWidth) };
}

/** Draw the stamp on page one, and only page one. Scanned pages stored sideways are handled. */
export async function stampFirstPage(
  pdf: Uint8Array,
  png: Uint8Array | string,
  placement: StampPlacement
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(pdf);
  const page = doc.getPage(0);
  const image = await doc.embedPng(png);
  const box = page.getCropBox();
  const rotation = ((page.getRotation().angle % 360) + 360) % 360;
  const sideways = rotation === 90 || rotation === 270;
  const shownWidth = sideways ? box.height : box.width;
  const shownHeight = sideways ? box.width : box.height;

  const ratio = image.height / image.width;
  const fitted = clampPlacement(placement, (ratio * shownWidth) / shownHeight);
  const width = fitted.width * shownWidth;
  const height = width * ratio;
  // The stamp's bottom-left corner, measured from the top-left of the page as shown...
  const u = fitted.x * shownWidth;
  const v = fitted.y * shownHeight + height;
  // ...moved into the page's own coordinates, which start bottom-left and ignore rotation.
  const [x, y] =
    rotation === 90
      ? [v, u]
      : rotation === 180
        ? [box.width - u, v]
        : rotation === 270
          ? [box.width - v, box.height - u]
          : [u, box.height - v];

  page.drawImage(image, { x: box.x + x, y: box.y + y, width, height, rotate: degrees(rotation) });
  return doc.save();
}

const PLACEMENT_KEY = 'opsdesk.invoiceStampPlacement';

// Storage can be unavailable (private window, blocked data), so every access may fail quietly.
export function loadStampPlacement(): StampPlacement {
  try {
    const p = JSON.parse(localStorage.getItem(PLACEMENT_KEY) ?? 'null') as StampPlacement | null;
    return p && [p.x, p.y, p.width].every((n) => Number.isFinite(n)) ? p : DEFAULT_PLACEMENT;
  } catch {
    return DEFAULT_PLACEMENT;
  }
}

export function saveStampPlacement(placement: StampPlacement): void {
  try {
    localStorage.setItem(PLACEMENT_KEY, JSON.stringify(placement));
  } catch {
    // The position then lasts until the page is closed.
  }
}
