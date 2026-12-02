import { describe, expect, it } from 'vitest';
import {
  applyRule,
  brokerKey,
  combineRule,
  excludedValues,
  parseRule,
  placesOf,
  readValue,
  ruleDomains,
  teachRule,
  type Segment,
  type TeachPage,
} from '@/lib/rateConRules';

const at = (text: string, x: number, y: number, w = 0.2): Segment => ({ text, x, y, w, h: 0.012 });
const sheet = (position: number, ...segments: Segment[]): TeachPage => ({ position, segments });

/** Teach on the first page, then read the second with the rule. */
function learnThenRead(field: Parameters<typeof teachRule>[0], taught: TeachPage, index: number, next: TeachPage) {
  const rule = teachRule(field, taught, taught.segments[index])!;
  return { rule, value: applyRule(field, rule, [next]) };
}

describe('readValue', () => {
  it('reads money, places and names', () => {
    expect(readValue('amount', '1 x $1,250.50')?.value).toBe('1250.50');
    expect(readValue('amount', 'no figure')).toBeNull();
    expect(readValue('pickup', 'DAYTON, OH 45402')?.value).toBe('Dayton, OH 45402');
    expect(readValue('delivery', 'Reno, NV')?.value).toBe('Reno, NV');
    expect(readValue('broker', 'Acme Brokerage')?.value).toBe('Acme Brokerage');
  });
});

describe('teaching', () => {
  it('remembers a label in front of the value, wherever it moves', () => {
    const { rule, value } = learnThenRead(
      'amount',
      sheet(2, at('Total Pay: $900.00', 0.1, 0.5)),
      0,
      sheet(2, at('Fee: $10.00', 0.1, 0.2), at('Total Pay: $1,325.00', 0.4, 0.8))
    );
    expect(rule).toMatchObject({ label: 'total pay:', inline: true });
    expect(value).toBe('1325.00');
  });

  it('remembers a label to the left and takes the value in the same spot beside it', () => {
    const { rule, value } = learnThenRead(
      'amount',
      sheet(1, at('Carrier Freight', 0.1, 0.4), at('$700.00', 0.6, 0.4)),
      1,
      sheet(1, at('$55.00', 0.6, 0.3), at('Carrier Freight', 0.1, 0.55), at('$810.00', 0.6, 0.55))
    );
    expect(rule.label).toBe('carrier freight');
    expect(value).toBe('810.00');
  });

  it('anchors a stop on its heading, not on the company or street under it', () => {
    const taught = sheet(1, at('Load At', 0.05, 0.4), at('FIRST WAREHOUSE', 0.2, 0.4), at('100 A STREET', 0.2, 0.42), at('DAYTON, OH 45402', 0.2, 0.44));
    const next = sheet(1, at('Load At', 0.05, 0.5), at('OTHER PLANT', 0.2, 0.5), at('9 B ROAD', 0.2, 0.52), at('RENO, NV 89501', 0.2, 0.54));
    const { rule, value } = learnThenRead('pickup', taught, 3, next);
    expect(rule.label).toBe('load at');
    expect(value).toBe('Reno, NV 89501');
  });

  it('falls back to the exact place only when there is no label', () => {
    const taught = sheet(1, at('$640.00', 0.7, 0.3));
    const rule = teachRule('amount', taught, taught.segments[0])!;
    expect(rule.label).toBeNull();
    expect(applyRule('amount', rule, [sheet(1, at('$655.00', 0.7, 0.305))])).toBe('655.00');
    expect(applyRule('amount', rule, [sheet(1, at('$655.00', 0.7, 0.4))])).toBeNull();
    expect(applyRule('amount', rule, [sheet(2, at('$655.00', 0.7, 0.3))])).toBeNull();
  });

  it('tells apart two boxes under the same label by where the value was taught', () => {
    // "Name" heads the broker's contact first on the page and the carrier second.
    const taught = sheet(
      1,
      at('Name', 0.1, 0.2, 0.05), at('John Crompton', 0.1, 0.22),
      at('Name', 0.35, 0.4, 0.05), at('Brabus Inc', 0.35, 0.42)
    );
    const rule = teachRule('carrier', taught, taught.segments[3])!;
    expect(rule.label).toBe('name');
    expect(applyRule('carrier', rule, [taught])).toBe('Brabus Inc');
    // On another rate con the boxes sit a little differently, still in the same order.
    const next = sheet(
      1,
      at('Name', 0.1, 0.18, 0.05), at('Anna Lee', 0.1, 0.2),
      at('Name', 0.35, 0.43, 0.05), at('Red Hill Trucking', 0.35, 0.45)
    );
    expect(applyRule('carrier', rule, [next])).toBe('Red Hill Trucking');
  });

  it('gives nothing when the label is gone, and refuses a click with no value', () => {
    const taught = sheet(1, at('Total Pay: $900.00', 0.1, 0.5), at('Notes', 0.1, 0.6));
    const rule = teachRule('amount', taught, taught.segments[0])!;
    expect(applyRule('amount', rule, [sheet(1, at('Detention: $50.00', 0.1, 0.5))])).toBeNull();
    expect(teachRule('amount', taught, taught.segments[1])).toBeNull();
  });
});

describe('load numbers and email domains', () => {
  it('reads a load number but not a date', () => {
    expect(readValue('load', 'LOAD #: 5551234')?.value).toBe('5551234');
    expect(readValue('load', 'T00123456')?.value).toBe('T00123456');
    expect(readValue('load', 'Date: 11/23/2026')).toBeNull();
  });

  it('teaches a load number by its label', () => {
    const { value } = learnThenRead('load', sheet(1, at('Trip Ref: 556677', 0.1, 0.1)), 0, sheet(1, at('Trip Ref: 990011', 0.1, 0.2)));
    expect(value).toBe('990011');
  });

  it('remembers the domain itself and reports whether it is there, not a lookalike', () => {
    const taught = sheet(1, at('Send to pay@Acme.com', 0.1, 0.1));
    const rule = teachRule('domain', taught, taught.segments[0])!;
    expect(rule.value).toBe('acme.com');
    expect(applyRule('domain', rule, [sheet(1, at('ops@acme.com.', 0, 0))])).toBe('acme.com');
    expect(applyRule('domain', rule, [sheet(1, at('ops@acme.com.evil.net', 0, 0), at('x@notacme.com', 0, 0))])).toBeNull();
  });
});

describe('several places', () => {
  const rule = (page: TeachPage, ...index: number[]) =>
    combineRule(
      index.map((i) => teachRule('amount', page, page.segments[i])!),
      undefined
    )!;

  it('tries each place in the order taught', () => {
    const taught = sheet(1, at('Total Pay: $900.00', 0.1, 0.2), at('Agreed Sum: $900.00', 0.1, 0.4));
    const both = rule(taught, 0, 1);
    expect(placesOf(both)).toHaveLength(2);
    expect(applyRule('amount', both, [sheet(1, at('Agreed Sum: $75.00', 0.1, 0.3))])).toBe('75.00');
    expect(applyRule('amount', both, [sheet(1, at('Agreed Sum: $75.00', 0.1, 0.3), at('Total Pay: $80.00', 0.1, 0.6))])).toBe('80.00');
  });

  it('keeps every earlier place, with the newest tried first', () => {
    const layout = sheet(1, at('Detention: $50.00', 0.1, 0.1), at('Grand Sum: $400.00', 0.1, 0.5));
    const first = rule(layout, 0);
    const added = combineRule([teachRule('amount', layout, layout.segments[1])!], first)!;
    expect(placesOf(added).map((p) => p.label)).toEqual(['grand sum:', 'detention:']);
    expect(applyRule('amount', added, [layout])).toBe('400.00');
    expect(placesOf(combineRule([teachRule('amount', layout, layout.segments[1])!], added)!)).toHaveLength(2);
  });

  it('reads the total of a charges table, whichever figure in it is picked', () => {
    const table = (...figures: string[]) =>
      sheet(
        1,
        at('Description', 0.1, 0.2, 0.1),
        at('Total', 0.8, 0.2, 0.06),
        ...figures.map((f, i) => at(f, 0.79, 0.23 + i * 0.03, 0.08)),
        at('Line Haul', 0.1, 0.23, 0.1)
      );
    const taught = table('$2,000.00', '$450.00', '$2,450.00');
    for (const index of [2, 3, 4]) {
      const learned = teachRule('amount', taught, taught.segments[index])!;
      expect(applyRule('amount', learned, [taught])).toBe('2450.00');
      // A rate con with another number of rows.
      expect(applyRule('amount', learned, [table('$900.00', '$10.00', '$40.00', '$950.00')])).toBe('950.00');
    }
  });

  it('reads the total through places saved row by row, whatever else sits lower in the column', () => {
    const table = sheet(
      1,
      at('Total', 0.8, 0.2, 0.06),
      at('Line Haul', 0.1, 0.23, 0.1),
      at('$100.00', 0.79, 0.23, 0.08),
      at('Fuel', 0.1, 0.26, 0.1),
      at('$100.00', 0.79, 0.26, 0.08),
      at('$200.00', 0.79, 0.29, 0.08),
      at('$100,000.00', 0.79, 0.4, 0.08)
    );
    const row = (label: string, y: number) => ({ label, inline: false, dx: 0.69, dy: 0, x: 0.79, y, page: 1 });
    const saved = { ...row('fuel', 0.26), more: [row('line haul', 0.23)] };
    expect(applyRule('amount', saved, [table])).toBe('200.00');
    expect(applyRule('amount', teachRule('amount', table, table.segments[2])!, [table])).toBe('200.00');
  });

  it('reads every stop under a repeated heading, and several domains', () => {
    const taught = sheet(
      1,
      at('Load At', 0.05, 0.2), at('DAYTON, OH 45402', 0.2, 0.22),
      at('Load At', 0.05, 0.5), at('RENO, NV 89501', 0.2, 0.52)
    );
    const stops = teachRule('pickup', taught, taught.segments[1])!;
    expect(applyRule('pickup', stops, [taught])).toBe('Dayton, OH 45402 | Reno, NV 89501');

    const mail = sheet(1, at('a@one.com', 0.1, 0.1), at('b@two.com', 0.1, 0.2));
    const domains = combineRule(mail.segments.map((s) => teachRule('domain', mail, s)!), undefined)!;
    expect(applyRule('domain', domains, [mail])).toBe('one.com,two.com');
    expect(ruleDomains(domains)).toEqual(['one.com', 'two.com']);
  });

  it('reads back a stored rule with its further places', () => {
    const one = { label: null, inline: false, dx: 0, dy: 0, x: 0.1, y: 0.2, page: 1 };
    expect(placesOf(parseRule({ ...one, more: [one, { label: 4 }] })!)).toHaveLength(2);
  });
});

describe('exclude places', () => {
  const taught = sheet(
    1,
    at('Shipper', 0.05, 0.2), at('Dayton, OH 45402', 0.05, 0.22),
    at('Shipper', 0.05, 0.5), at('Reno, NV 89501', 0.05, 0.52)
  );
  // A place with no label, so it reads only the one stop, unlike the heading the stops are read by.
  const reno = { label: null, inline: false, dx: 0, dy: 0, x: 0.05, y: 0.52, page: 1, exclude: true };

  it('takes what an exclude place reads out of the result', () => {
    const all = teachRule('pickup', taught, taught.segments[1])!;
    expect(applyRule('pickup', all, [taught])).toBe('Dayton, OH 45402 | Reno, NV 89501');
    const rule = combineRule([reno], all)!;
    expect(applyRule('pickup', rule, [taught])).toBe('Dayton, OH 45402');
    // Nothing is taught by an exclude place alone.
    expect(applyRule('pickup', reno, [taught])).toBeNull();
    expect(excludedValues('pickup', reno, [taught])).toEqual(['Reno, NV 89501']);
  });

  it('is told apart from an include place, and cancelled by the opposite choice', () => {
    const include = { ...reno, exclude: undefined };
    expect(placesOf(combineRule([include], reno))).toHaveLength(1);
    expect(placesOf(combineRule([include], reno))[0].exclude).toBeUndefined();
    expect(placesOf(combineRule([reno], reno))).toHaveLength(1);
  });

  it('is kept when stored', () => {
    expect(parseRule(reno)?.exclude).toBe(true);
    expect(parseRule({ ...reno, exclude: 'yes' })).toBeNull();
    expect(placesOf(parseRule({ ...reno, more: [reno] })!).every((p) => p.exclude)).toBe(true);
  });
});

describe('stored rules', () => {
  it('accepts a well-formed rule only', () => {
    expect(parseRule({ label: null, inline: false, dx: 0, dy: 0, x: 0.1, y: 0.2, page: 1 })).not.toBeNull();
    expect(parseRule({ label: 5 })).toBeNull();
  });

  it('files one broker under one key', () => {
    expect(brokerKey('NORTHERN SAMPLE LOGISTICS INC')).toBe(brokerKey('Northern Sample Logistics, Inc.'));
  });
});
