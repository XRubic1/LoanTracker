/**
 * Telling a broker by its logo, for rate cons that carry no name. A logo marked once is remembered as a small
 * grey grid with where it sat; later pages are searched around that spot for the same picture. This is plain
 * picture comparison, not machine learning, so it works on scans as well as typed pages.
 */

/** A page drawn in grey, one byte per pixel. */
export interface GrayPage {
  width: number;
  height: number;
  data: Uint8Array;
  /** Which page of which document, where that matters. */
  file?: string;
  page?: number;
}

/** A rectangle on a page, as fractions of its width and height. */
export interface LogoBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface BrokerLogo {
  id: number;
  brokerKey: string;
  brokerName: string;
  box: LogoBox;
  /** The grid of grey levels, base64. */
  signature: string;
  /** A small picture of it, to show what was saved. */
  image: string;
}

const COLUMNS = 48;
const ROWS = 24;
/** How alike two grids must be, from -1 to 1. Different logos in one spot score far lower. */
export const MATCH = 0.78;
/** Grids flatter than this are blank paper, which would match any other blank paper. */
const MIN_CONTRAST = 12;

/** Sums of every rectangle from the top-left corner, so any area's average costs four look-ups. Kept per page. */
const sumsOf = new WeakMap<GrayPage, Int32Array>();
function integral(page: GrayPage): Int32Array {
  const known = sumsOf.get(page);
  if (known) return known;
  const { width, height, data } = page;
  const sums = new Int32Array((width + 1) * (height + 1));
  for (let y = 0; y < height; y += 1) {
    let row = 0;
    for (let x = 0; x < width; x += 1) {
      row += data[y * width + x];
      sums[(y + 1) * (width + 1) + x + 1] = sums[y * (width + 1) + x + 1] + row;
    }
  }
  sumsOf.set(page, sums);
  return sums;
}

/** Where a grid's cells begin and end, in pixels, along one direction. */
function edges(start: number, length: number, cells: number, size: number): Int32Array {
  const out = new Int32Array(cells * 2);
  for (let i = 0; i < cells; i += 1) {
    const from = Math.max(0, Math.min(size - 1, Math.round((start + (length * i) / cells) * size)));
    const to = Math.max(from + 1, Math.min(size, Math.round((start + (length * (i + 1)) / cells) * size)));
    out[i * 2] = from;
    out[i * 2 + 1] = to;
  }
  return out;
}

/** The average grey of each cell of a grid laid over a box, written into `grid`. */
function sample(page: GrayPage, box: LogoBox, columns: number, rows: number, grid = new Float64Array(columns * rows)) {
  const sums = integral(page);
  const across = page.width + 1;
  const x = edges(box.x, box.w, columns, page.width);
  const y = edges(box.y, box.h, rows, page.height);
  for (let r = 0; r < rows; r += 1) {
    const top = y[r * 2] * across;
    const bottom = y[r * 2 + 1] * across;
    const tall = y[r * 2 + 1] - y[r * 2];
    for (let c = 0; c < columns; c += 1) {
      const left = x[c * 2];
      const right = x[c * 2 + 1];
      const total = sums[bottom + right] - sums[top + right] - sums[bottom + left] + sums[top + left];
      grid[r * columns + c] = total / (tall * (right - left));
    }
  }
  return grid;
}

/** Take a grid's brightness and contrast out, in place; false when it has next to none. */
function normalise(grid: Float64Array): boolean {
  let total = 0;
  for (let i = 0; i < grid.length; i += 1) total += grid[i];
  const mean = total / grid.length;
  let squares = 0;
  for (let i = 0; i < grid.length; i += 1) squares += (grid[i] - mean) * (grid[i] - mean);
  const spread = Math.sqrt(squares / grid.length);
  if (spread < MIN_CONTRAST) return false;
  for (let i = 0; i < grid.length; i += 1) grid[i] = (grid[i] - mean) / spread;
  return true;
}

function likeness(a: Float64Array, b: Float64Array): number {
  let total = 0;
  for (let i = 0; i < a.length; i += 1) total += a[i] * b[i];
  return total / a.length;
}

const encode = (grid: Float64Array) => btoa(String.fromCharCode(...grid.map((v) => Math.round(v))));
const decode = (text: string) => Float64Array.from(atob(text), (c) => c.charCodeAt(0));

/** The grid to remember for a marked box; null when the box holds nothing to recognise. */
export function logoSignature(page: GrayPage, box: LogoBox): string | null {
  const grid = sample(page, box, COLUMNS, ROWS);
  return normalise(grid.slice()) ? encode(grid) : null;
}

/** Neighbouring cells averaged, for a quicker and more forgiving first look. */
function halve(grid: Float64Array): Float64Array {
  const half = new Float64Array((COLUMNS / 2) * (ROWS / 2));
  for (let r = 0; r < ROWS; r += 1) {
    for (let c = 0; c < COLUMNS; c += 1) half[(r >> 1) * (COLUMNS / 2) + (c >> 1)] += grid[r * COLUMNS + c] / 4;
  }
  return half;
}

/**
 * How well a saved logo is found on a page, looking a little around and slightly larger and smaller than where
 * it was marked, since scans and print-outs shift.
 */
export function logoScore(page: GrayPage, logo: Pick<BrokerLogo, 'box' | 'signature'>): number {
  const fine = decode(logo.signature);
  if (fine.length !== COLUMNS * ROWS) return 0;
  const rough = halve(fine);
  if (!normalise(fine) || !normalise(rough)) return 0;
  const { box } = logo;
  const half = new Float64Array(rough.length);
  const full = new Float64Array(fine.length);
  const score = (dx: number, dy: number, scale: number, wanted: Float64Array, into: Float64Array, columns: number) => {
    const place = {
      x: box.x + dx - (box.w * (scale - 1)) / 2,
      y: box.y + dy - (box.h * (scale - 1)) / 2,
      w: box.w * scale,
      h: box.h * scale,
    };
    sample(page, place, columns, into.length / columns, into);
    return normalise(into) ? likeness(into, wanted) : 0;
  };
  // A first pass over the surroundings on the coarse grid, then a closer one around the few best spots.
  const spots: { dx: number; dy: number; value: number }[] = [];
  for (let i = -8; i <= 8; i += 1) {
    for (let j = -8; j <= 8; j += 1) {
      spots.push({ dx: i * 0.008, dy: j * 0.008, value: score(i * 0.008, j * 0.008, 1, rough, half, COLUMNS / 2) });
    }
  }
  let best = { value: 0, dx: 0, dy: 0, scale: 1 };
  const look = (dx: number, dy: number, scale: number) => {
    const value = score(dx, dy, scale, fine, full, COLUMNS);
    if (value > best.value) best = { value, dx, dy, scale };
  };
  for (const spot of spots.sort((a, b) => b.value - a.value).slice(0, 3)) {
    for (const scale of [0.92, 1, 1.08]) {
      for (let i = -2; i <= 2; i += 1) for (let j = -2; j <= 2; j += 1) look(spot.dx + i * 0.003, spot.dy + j * 0.003, scale);
    }
  }
  const near = { ...best };
  for (let i = -1; i <= 1; i += 1) for (let j = -1; j <= 1; j += 1) look(near.dx + i * 0.001, near.dy + j * 0.001, near.scale);
  return best.value;
}

type Found = { brokerKey: string; brokerName: string; score: number };

/** The brokers whose logo is on any of these pages, best first, one entry each. */
export function findLogos(pages: GrayPage[], logos: BrokerLogo[]): Found[] {
  const best = new Map<string, Found>();
  for (const logo of logos) {
    for (const page of pages) {
      const score = logoScore(page, logo);
      if (score >= MATCH && score > (best.get(logo.brokerKey)?.score ?? 0)) {
        best.set(logo.brokerKey, { brokerKey: logo.brokerKey, brokerName: logo.brokerName, score });
      }
    }
  }
  return [...best.values()].sort((a, b) => b.score - a.score);
}

const breathe = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * One invoice's logos: the billed broker's first. Other brokers' are looked for only when that one is absent
 * and the text does not name the billed broker either. Pauses between logos so the page stays responsive.
 */
export async function matchLogos(
  pages: GrayPage[],
  logos: BrokerLogo[],
  billed: { key: string; namedInText: boolean },
  pause: () => Promise<void> = breathe
): Promise<Found[]> {
  const search = async (some: BrokerLogo[]) => {
    const found: Found[] = [];
    for (const logo of some) {
      await pause();
      found.push(...findLogos(pages, [logo]));
    }
    return found.sort((a, b) => b.score - a.score).filter((f, i, all) => all.findIndex((x) => x.brokerKey === f.brokerKey) === i);
  };
  const mine = await search(logos.filter((l) => l.brokerKey === billed.key));
  if (mine.length || billed.namedInText) return mine;
  return search(logos.filter((l) => l.brokerKey !== billed.key));
}
