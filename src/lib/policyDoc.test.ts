import { describe, expect, it } from 'vitest';
import { checkItems, diffLines } from '@/lib/policyDoc';

const policy = (rule: string) => ({ id: 3, title: 'BOL verification', document: 'bol' as const, carrier: '', rule, active: true });

describe('policy documents', () => {
  it('checks each rule under its subtitle', () => {
    const items = checkItems([policy('## Signature\n- Receiver signed, else put the invoice on hold.\n\n## Places\n- Pickup matches the rate con.')]);
    expect(items.map((i) => [i.id, i.title])).toEqual([[3000, 'BOL verification · Signature'], [3001, 'BOL verification · Places']]);
  });
  it('keeps a plain sentence as one rule', () => {
    expect(checkItems([policy('BOL must be signed.')]).map((i) => i.rule)).toEqual(['BOL must be signed.']);
  });
  it('checks a sentence written without a dash beside the ones with', () => {
    expect(checkItems([policy('Must be signed.\n- Dates match.')]).map((i) => i.rule)).toEqual(['Must be signed.', 'Dates match.']);
  });
  it('marks only what was added or taken out', () => {
    const d = diffLines('## A\n- one\n- two', '## A\n- one\n- new\n- two');
    expect(d.after.filter((r) => r.changed).map((r) => r.text)).toEqual(['- new']);
    expect(d.before.some((r) => r.changed)).toBe(false);
  });
});
