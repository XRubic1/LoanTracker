import { describe, expect, it } from 'vitest';
import { brokerAddresses, brokerAddressText, formatPhone } from './contactFormat';

describe('contactFormat', () => {
  it('writes US numbers one way and leaves the rest alone', () => {
    expect(formatPhone('3172813011')).toBe('(317) 281-3011');
    expect(formatPhone('+1 317.281.3011')).toBe('(317) 281-3011');
    expect(formatPhone('317-281-3011 ext 4')).toBe('317-281-3011 ext 4');
    expect(formatPhone('281-3011')).toBe('281-3011');
  });
  it('never lists the archive address as the broker’s', () => {
    expect(brokerAddresses(['a@x.com', 'ArchiveTru.Cadence@gmail.com'])).toEqual(['a@x.com']);
    expect(brokerAddressText('a@x.com; archivetru.cadence@gmail.com')).toBe('a@x.com');
  });
});
