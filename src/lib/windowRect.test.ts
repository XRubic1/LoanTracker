import { describe, expect, it } from 'vitest';
import { fitRect, MIN_SIZE, moveRect, openingRect, resizeRect } from '@/lib/windowRect';

const screen = { w: 1400, h: 900 };
const start = { x: 200, y: 100, w: 800, h: 600 };

describe('floating window', () => {
  it('opens centred and inside the screen', () => {
    expect(openingRect(screen)).toEqual({ x: 250, y: 40, w: 900, h: 820 });
    expect(openingRect({ w: 600, h: 500 })).toEqual({ x: 16, y: 16, w: 568, h: 468 });
  });

  it('moves, but never loses its title bar off the screen', () => {
    expect(moveRect(start, 50, -30, screen)).toEqual({ x: 250, y: 70, w: 800, h: 600 });
    expect(moveRect(start, -5000, -5000, screen)).toMatchObject({ x: -680, y: 0 });
    expect(moveRect(start, 5000, 5000, screen)).toMatchObject({ x: 1280, y: 860 });
  });

  it('resizes from any side, keeping the opposite one still', () => {
    expect(resizeRect(start, 'se', 100, 50, screen)).toEqual({ x: 200, y: 100, w: 900, h: 650 });
    expect(resizeRect(start, 'nw', -100, -50, screen)).toEqual({ x: 100, y: 50, w: 900, h: 650 });
    expect(resizeRect(start, 'w', 100, 999, screen)).toEqual({ x: 300, y: 100, w: 700, h: 600 });
  });

  it('stops at the minimum size and at the screen edge', () => {
    expect(resizeRect(start, 'se', -5000, -5000, screen)).toMatchObject({ x: 200, y: 100, ...MIN_SIZE });
    expect(resizeRect(start, 'nw', 5000, 5000, screen)).toEqual({ x: 560, y: 300, ...MIN_SIZE });
    expect(resizeRect(start, 'se', 5000, 5000, screen)).toEqual({ x: 200, y: 100, w: 1200, h: 800 });
  });

  it('keeps its size while a hidden tab reports none', () => {
    expect(fitRect(start, { w: 0, h: 0 })).toEqual(start);
    expect(openingRect({ w: 0, h: 0 })).toMatchObject({ w: 900, h: 700 });
  });

  it('shrinks to a smaller browser', () => {
    expect(fitRect(start, { w: 700, h: 500 })).toEqual({ x: 200, y: 100, w: 700, h: 500 });
  });
});
