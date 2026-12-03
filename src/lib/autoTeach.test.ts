import { describe, expect, it } from 'vitest';
import { AutoTeacher, proposeRule } from '@/lib/autoTeach';
import { applyRule, type Segment, type TeachPage } from '@/lib/rateConRules';

const seg = (text: string, x: number, y: number, w = 0.12): Segment => ({ text, x, y, w, h: 0.012 });
/** A rate con in the style of one broker, with its own load number and rate. */
const rateCon = (load: string, rate: string): TeachPage => ({
  position: 2,
  segments: [seg('Load Confirmation', 0.1, 0.05, 0.3), seg('Load Number:', 0.1, 0.1), seg(load, 0.3, 0.1), seg('Total Pay', 0.6, 0.5), seg(rate, 0.8, 0.5), seg('Order Date:', 0.1, 0.14), seg('11/20/2026', 0.3, 0.14)],
});

describe('where the portal\'s value sits', () => {
  it('is found from the load number the portal holds, even in a shape the reader does not know', () => {
    const rule = proposeRule('load', [rateCon('8KF9413', '$2,200.00')], '8KF9413');
    expect(rule).toMatchObject({ label: 'load number:' });
    // The rule then reads another load of the same broker.
    expect(applyRule('load', rule!, [rateCon('8KF7995', '$2,200.00')])).toBe('8KF7995');
  });

  it('finds the amount from the billed amount', () => {
    const rule = proposeRule('amount', [rateCon('8KF9413', '$2,200.00')], 2200);
    expect(rule).not.toBeNull();
    expect(applyRule('amount', rule!, [rateCon('8KF7995', '$1,850.00')])).toBe('1850.00');
  });

  it('proposes nothing when the value is not on the pages', () => {
    expect(proposeRule('load', [rateCon('8KF9413', '$2,200.00')], '9999999')).toBeNull();
    expect(proposeRule('amount', [rateCon('8KF9413', '$2,200.00')], 3100)).toBeNull();
  });
});

describe('teaching from several invoices', () => {
  const consider = (teacher: AutoTeacher, key: number, load: string, over: Partial<Parameters<AutoTeacher['consider']>[0]> = {}) =>
    teacher.consider({ brokerName: 'J.B. HUNT', invoiceKey: key, field: 'load', pages: [rateCon(load, '$2,200.00')], known: load, current: null, rules: undefined, ...over });

  it('saves a place once two invoices agree, and only once', () => {
    const teacher = new AutoTeacher();
    consider(teacher, 1, '8KF9413');
    expect(teacher.ready()).toEqual([]);
    consider(teacher, 2, '8KF7995');
    const [taught] = teacher.ready();
    expect(taught).toMatchObject({ brokerName: 'J.B. HUNT', field: 'load', invoices: 2 });
    teacher.saved('J.B. HUNT', 'load');
    expect(teacher.ready()).toEqual([]);
    consider(teacher, 3, '8KF9483');
    expect(teacher.ready()).toEqual([]);
  });

  it('leaves alone a field already taught, and one the reader already gets right', () => {
    const teacher = new AutoTeacher();
    consider(teacher, 1, '8KF9413', { rules: { load: { label: 'x', inline: true, dx: 0, dy: 0, x: 0, y: 0, page: 1 } } });
    consider(teacher, 2, '8KF7995', { rules: { load: { label: 'x', inline: true, dx: 0, dy: 0, x: 0, y: 0, page: 1 } } });
    consider(teacher, 3, '8KF9483', { current: '8KF9483' });
    consider(teacher, 4, '8KF9519', { current: '8KF-9519' });
    expect(teacher.ready()).toEqual([]);
  });

  it('does not teach a rate that differs from the billed amount: that may be a real mismatch', () => {
    const teacher = new AutoTeacher();
    for (const key of [1, 2, 3]) {
      teacher.consider({ brokerName: 'J.B. HUNT', invoiceKey: key, field: 'amount', pages: [rateCon('8KF9413', '$2,200.00')], known: 2200, current: 1900, rules: undefined });
    }
    expect(teacher.ready()).toEqual([]);
  });

  it('does not save a place the broker\'s invoices disagree on', () => {
    const teacher = new AutoTeacher();
    const moved = (load: string): TeachPage => ({ position: 2, segments: [seg('Reference:', 0.1, 0.3), seg(load, 0.3, 0.3), seg('Load Number:', 0.1, 0.1), seg('zzz', 0.3, 0.1)] });
    consider(teacher, 1, '8KF9413');
    consider(teacher, 2, '8KF7995', { pages: [moved('8KF7995')] });
    consider(teacher, 3, '8KF9483', { pages: [moved('8KF9483')] });
    consider(teacher, 4, '8KF9519', { pages: [moved('8KF9519')] });
    // The winner has 3 of 4 proposals here, so it is saved, and it is the place most invoices showed.
    const ready = teacher.ready();
    expect(ready).toHaveLength(1);
    expect(ready[0].rule.label).toBe('reference:');
  });
});
