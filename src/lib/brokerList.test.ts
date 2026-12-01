import { describe, expect, it } from 'vitest';
import { brokersFromNames, mergeBrokers, parseDomains } from '@/lib/brokerList';

// Made-up brokers.
describe('broker list', () => {
  it('lists one broker once, however it is spelled', () => {
    expect(brokersFromNames(['ACME BROKERAGE LLC', 'Acme Brokerage, Inc.', '', 'Zorvex'])).toEqual([
      { key: 'acme brokerage', name: 'ACME BROKERAGE LLC' },
      { key: 'zorvex', name: 'Zorvex' },
    ]);
    expect(mergeBrokers([{ key: 'a', name: 'First' }], [{ key: 'a', name: 'Second' }])).toEqual([{ key: 'a', name: 'First' }]);
  });

  it('takes several domains or email addresses at once, and says which are not', () => {
    expect(parseDomains('www.acme.com, pay@mail.acme-logistics.com; ACME.COM nonsense')).toEqual({
      domains: ['acme.com', 'acme-logistics.com'],
      bad: ['nonsense'],
    });
  });
});
