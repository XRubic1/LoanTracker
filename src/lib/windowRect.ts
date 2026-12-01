/** Where a floating window sits: moving it, resizing it and keeping it reachable. All in screen pixels. */

export interface Size {
  w: number;
  h: number;
}

export interface Rect extends Size {
  x: number;
  y: number;
}

/** The edge or corner being dragged, by compass point. */
export type Edge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

export const MIN_SIZE: Size = { w: 440, h: 400 };
/** How much of the title bar must stay on screen, so the window can always be dragged back. */
const GRIP = { w: 120, h: 40 };

/** The lower bound wins when the two cross. */
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(value, high));
const smallest = (screen: Size): Size => ({ w: Math.min(MIN_SIZE.w, screen.w), h: Math.min(MIN_SIZE.h, screen.h) });

/** A window no smaller than the minimum, no bigger than the screen, with its title bar still to hand. */
export function fitRect(rect: Rect, screen: Size): Rect {
  // A hidden tab can report no size at all; the window is left as it is until there is a screen to fit.
  if (screen.w <= 0 || screen.h <= 0) return rect;
  const min = smallest(screen);
  const w = clamp(rect.w, min.w, screen.w);
  const h = clamp(rect.h, min.h, screen.h);
  return { w, h, x: clamp(rect.x, GRIP.w - w, screen.w - GRIP.w), y: clamp(rect.y, 0, screen.h - GRIP.h) };
}

/** Where a window first opens: large and centred. */
export function openingRect(screen: Size): Rect {
  if (screen.w <= 0 || screen.h <= 0) return { x: 16, y: 16, w: 900, h: 700 };
  const w = Math.min(900, screen.w - 32);
  const h = Math.min(820, screen.h - 32);
  return fitRect({ w, h, x: (screen.w - w) / 2, y: (screen.h - h) / 2 }, screen);
}

export const moveRect = (start: Rect, dx: number, dy: number, screen: Size): Rect =>
  fitRect({ ...start, x: start.x + dx, y: start.y + dy }, screen);

/** Drag one edge or corner; the opposite side stays where it is. */
export function resizeRect(start: Rect, edge: Edge, dx: number, dy: number, screen: Size): Rect {
  const min = smallest(screen);
  let { x, y, w, h } = start;
  if (edge.includes('e')) w = clamp(start.w + dx, min.w, Math.min(screen.w, screen.w - start.x));
  if (edge.includes('s')) h = clamp(start.h + dy, min.h, screen.h - start.y);
  if (edge.includes('w')) {
    const right = start.x + start.w;
    x = Math.min(clamp(start.x + dx, Math.min(0, start.x), right), right - min.w);
    w = right - x;
  }
  if (edge.includes('n')) {
    const bottom = start.y + start.h;
    y = Math.min(clamp(start.y + dy, 0, bottom), bottom - min.h);
    h = bottom - y;
  }
  return fitRect({ x, y, w, h }, screen);
}
