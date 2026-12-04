import { describe, expect, it } from 'vitest';
import { cleanDot, crashBadge, inBatches, parseCrashes, summarizeCrashes } from './crashSummary';

const raw = (over: Record<string, unknown>) => ({
  date: '2026-09-08',
  dot_number: 3002294,
  report_number: '7J4BHQE1W0',
  report_state: 'TX',
  city: 'DALLAS',
  fatalities: 0,
  injuries: 0,
  tow_away: true,
  ...over,
});

const today = '2026-12-04';
const rows = parseCrashes([
  raw({ date: '2026-09-25', report_number: 'A' }),
  raw({ date: '2026-09-08', report_number: 'B', fatalities: 1 }),
  raw({ date: '2026-04-02', report_number: 'C', injuries: 1, tow_away: false, report_state: 'IN' }),
  raw({ date: '2024-06-29', report_number: 'D', injuries: 1 }),
  raw({ date: '2022-01-01', report_number: 'OLD' }),
  raw({ date: '2026-09-25', report_number: 'A' }),
]);

describe('crash summary', () => {
  const s = summarizeCrashes(rows, today);

  it('counts what is inside the six-month window, once each', () => {
    expect(s.total).toBe(2); // 04/02, 2024 and 2022 are older than six months
    expect(s.fatalCrashes).toBe(1);
    expect(s.fatalities).toBe(1);
    expect(s.injuries).toBe(0);
    expect(s.towAways).toBe(2);
    expect(s.lastDate).toBe('2026-09-25');
  });

  it('lists fatal crashes first and flags the client as fatal', () => {
    expect(s.crashes[0]).toMatchObject({ reportNumber: 'B', fatalities: 1, state: 'TX' });
    expect(s.severity).toBe('fatal');
    expect(crashBadge(s)).toBe('1 fatality');
  });

  it('is accidents without a death, and clean with none', () => {
    const none = summarizeCrashes(rows.filter((r) => r.fatalities === 0), today);
    expect(none.severity).toBe('accidents');
    expect(crashBadge(none)).toBe('1 accident');
    expect(summarizeCrashes([], today).severity).toBe('clean');
    expect(crashBadge(summarizeCrashes([], today))).toBe('No accidents');
  });

  it('skips rows without a usable date and cleans USDOT numbers', () => {
    expect(parseCrashes([{ date: 'soon' }, null, 5])).toEqual([]);
    expect(cleanDot(' DOT 03002294 ')).toBe('3002294');
    expect(cleanDot('abc')).toBe('');
  });

  it('splits a long list into groups of 100', () => {
    const groups = inBatches(Array.from({ length: 250 }, (_, i) => i));
    expect(groups.map((g) => g.length)).toEqual([100, 100, 50]);
  });
});
