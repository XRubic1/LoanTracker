import { afterEach, describe, expect, it } from 'vitest';
import { apartByEnding, brokerKey, exactKey, setSplitBrokers } from '@/lib/brokerSplit';
import { keyedApart } from '@/lib/brokerList';
import { sameCompany } from '@/lib/rateCon';

afterEach(() => setSplitBrokers([]));

describe('brokers that differ only by INC', () => {
  it('stay one broker until both spellings have been billed', () => {
    expect(brokerKey('Trinity Logistics INC')).toBe('trinity logistics');
    expect(brokerKey('Trinity Logistics')).toBe('trinity logistics');
    setSplitBrokers(['Trinity Logistics INC', 'Trinity Logistics INC.']);
    expect(brokerKey('Trinity Logistics INC')).toBe('trinity logistics');
  });

  it('are filed apart once both have been billed', () => {
    setSplitBrokers(['Trinity Logistics', 'Trinity Logistics INC', 'Acme LLC']);
    expect(brokerKey('Trinity Logistics')).toBe('trinity logistics');
    expect(brokerKey('Trinity Logistics INC')).toBe('trinity logistics inc');
    expect(brokerKey('Trinity Logistics, Inc.')).toBe('trinity logistics inc');
    expect(brokerKey('Acme')).toBe('acme');
    expect(apartByEnding('Trinity Logistics', 'Trinity Logistics INC')).toBe(true);
    expect(apartByEnding('Trinity Logistics INC', 'Trinity Logistics Inc.')).toBe(false);
    expect(sameCompany('Trinity Logistics', 'Trinity Logistics INC')).toBe(false);
  });

  it('are two rows in the broker list', () => {
    const rows = [
      { key: exactKey('Trinity Logistics'), name: 'Trinity Logistics' },
      { key: exactKey('Trinity Logistics INC'), name: 'Trinity Logistics INC' },
    ];
    expect(keyedApart(rows).map((b) => b.key).sort()).toEqual(['trinity logistics', 'trinity logistics inc']);
  });
});
