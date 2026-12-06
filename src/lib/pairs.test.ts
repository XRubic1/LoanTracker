import { describe, expect, it } from 'vitest';
import type { InvoiceOutcome } from '@/lib/batchMonitor';
import { applyPair, buildPairs, pairSignature } from '@/lib/pairs';

const flagged: InvoiceOutcome = { invoiceNo: '1', broker: 'AFN, LLC (ADVANTAGE FREIGHT NETWORK)', level: 'error', kind: 'not_on_rc', message: 'Domain not on RC', compared: true, found: ['globaltranz.com', 'purelogistics.us'] };
const key = 'afn advantage freight network';

describe('pairSignature', () => {
  it('is the domains the rate con showed, sorted', () => expect(pairSignature(flagged)).toBe('globaltranz.com,purelogistics.us'));
  it('falls back to the other company the AI read, and is nothing for a scan', () => {
    expect(pairSignature({ kind: 'not_set_up', found: [], otherName: 'GLOBALTRANZ' })).toBe('name:globaltranz');
    expect(pairSignature({ kind: 'scan', found: [] })).toBeNull();
  });
});

describe('applyPair', () => {
  const rows = (verdicts: ('ok' | 'wrong')[]) => buildPairs(verdicts.map((verdict) => ({ brokerKey: key, signature: 'globaltranz.com,purelogistics.us', verdict })));
  it('leaves one decision alone: one click is one person’s guess', () => {
    expect(applyPair(flagged, rows(['ok']))).toBe(flagged);
  });
  it('settles a pair marked fine twice', () => {
    expect(applyPair(flagged, rows(['ok', 'ok']))).toMatchObject({ level: 'ok', label: 'Accepted before (2×)' });
  });
  it('flags a pair confirmed wrong at once, and says how often', () => {
    const out = applyPair(flagged, rows(['wrong', 'wrong']));
    expect(out).toMatchObject({ level: 'error', kind: 'known_mixup', label: 'Known mix-up (2×)' });
    expect(out.message).toContain('confirmed wrong 2 times');
  });
  it('leaves a pair decided both ways to the checks', () => {
    expect(applyPair(flagged, rows(['ok', 'ok', 'wrong']))).toBe(flagged);
  });
  it('never touches an invoice that already passed', () => {
    const ok = { ...flagged, level: 'ok' as const };
    expect(applyPair(ok, rows(['wrong']))).toBe(ok);
  });
});

import { domainsOfEmails } from '@/lib/ownDomains';
import { checkBroker } from '@/lib/brokerKnowledge';
describe('the client’s own email domains', () => {
  it('are taken from its contact emails, leaving out free mail', () => {
    expect(domainsOfEmails('dispatch@adams-express.com; billing@adams-express.com, owner@gmail.com')).toEqual(['adams-express.com']);
    expect(domainsOfEmails(null)).toEqual([]);
  });
  it('are ignored on a rate con, so the carrier’s address is not taken for the broker’s', () => {
    const pages = [
      { file: 'a.pdf', page: 1, lines: ['Invoice'], segments: [] },
      { file: 'a.pdf', page: 2, lines: ['Rate Confirmation', 'Carrier: Adams Express Lines dispatch@adams-express.com', 'Broker contact ops@ryder.com'], segments: [] },
    ];
    const input = { pages, brokerName: 'RYDER', carrierName: 'ADAMS EXPRESS LINES', portalLoad: '', rateConLoad: null, facts: [], rules: {} as never };
    const withOwn = checkBroker({ ...input, ownDomains: ['adams-express.com'] });
    expect(withOwn.domains.map((d) => d.domain)).not.toContain('adams-express.com');
    expect(withOwn.domains.map((d) => d.domain)).toContain('ryder.com');
  });
});
