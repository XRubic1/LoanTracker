import { describe, expect, it } from 'vitest';
import { invoiceKeyOf } from './invoiceKey';
import { brokerKeyOf } from '../../supabase/functions/client-analysis/brokerCollect';

describe('invoiceKeyOf', () => {
  it('matches the server rule', () => {
    for (const name of ['C.H. ROBINSON', 'C.H. ROBINSON COMPANY', 'C.H. Robinson Co, Inc.', 'RXO fka XPO LOGISTICS, LLC', 'TQL (Total Quality)']) {
      expect(invoiceKeyOf(name)).toBe(brokerKeyOf(name));
    }
  });
  it('keeps one broker together however it is spelled', () => {
    expect(invoiceKeyOf('C.H. ROBINSON COMPANY')).toBe(invoiceKeyOf('C.H. Robinson'));
  });
});
