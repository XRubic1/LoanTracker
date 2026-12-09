import { describe, expect, it } from 'vitest';
import { inNightlyWindow, skopjeHour } from './nightlyWindow';

describe('nightly window (Europe/Skopje)', () => {
  it('is midnight at 23:00 UTC in winter (UTC+1)', () => {
    expect(skopjeHour(new Date('2026-12-09T23:00:00Z'))).toBe(0);
    expect(inNightlyWindow(new Date('2026-12-09T23:00:00Z'))).toBe(true);
    expect(inNightlyWindow(new Date('2026-12-09T22:55:00Z'))).toBe(false);
  });
  it('is midnight at 22:00 UTC in summer (UTC+2)', () => {
    expect(skopjeHour(new Date('2026-07-09T22:00:00Z'))).toBe(0);
    expect(inNightlyWindow(new Date('2026-07-09T22:00:00Z'))).toBe(true);
    expect(inNightlyWindow(new Date('2026-07-09T21:55:00Z'))).toBe(false);
  });
  it('closes after 02:59 local time in both seasons', () => {
    expect(inNightlyWindow(new Date('2026-12-10T01:59:00Z'))).toBe(true);
    expect(inNightlyWindow(new Date('2026-12-10T02:00:00Z'))).toBe(false);
    expect(inNightlyWindow(new Date('2026-07-10T00:59:00Z'))).toBe(true);
    expect(inNightlyWindow(new Date('2026-07-10T01:00:00Z'))).toBe(false);
  });
  it('follows the clock change, not a fixed offset', () => {
    // Clocks go forward on the last Sunday of March: 2026-03-29 01:00 UTC.
    expect(skopjeHour(new Date('2026-03-28T23:00:00Z'))).toBe(0);
    expect(skopjeHour(new Date('2026-03-29T22:00:00Z'))).toBe(0);
  });
});
