import { describe, expect, it } from 'vitest';
import { checkInventory, decide, sequenceFit, withDeepCheck } from '@/lib/deepCheck';
import type { InvoiceOutcome } from '@/lib/batchMonitor';

describe('checkInventory', () => {
  const page = 'Dispatch ops@arrivelogistics.com or billing@gmail.com. Remit audit@audit.triumphpay.com';
  it('keeps company domains whose address is on the page', () => {
    const fields = { emails: [{ email: 'ops@arrivelogistics.com', quote: 'Dispatch ops@arrivelogistics.com' }, { email: 'x@fake.com', quote: 'x@fake.com' }, { email: 'billing@gmail.com', quote: 'billing@gmail.com' }] };
    expect(checkInventory(fields, page)).toEqual(['arrivelogistics.com']);
  });
});

describe('sequenceFit', () => {
  const paid = ['40491294', '40501111', '40771234', '40881235'];
  it('fits when the shape and first digits follow the recent paid ones', () => expect(sequenceFit('40999999', paid).status).toBe('fits'));
  it('is unlike when the first digits differ', () => expect(sequenceFit('85681284', paid).status).toBe('unlike'));
  it('says too few when there are not enough paid invoices', () => expect(sequenceFit('40999999', ['40491294']).status).toBe('unknown'));
});

describe('decide', () => {
  const base = { aiFoundSystemDomain: false, aiFoundNone: true, sequence: 'unknown', paidDomains: 'unknown', logo: 'none' } as const;
  it('clears an invoice whose domain the AI found', () => expect(decide({ ...base, aiFoundSystemDomain: true }).level).toBe('ok'));
  it('is wrong only when several checks agree', () => {
    expect(decide({ ...base, sequence: 'unlike', paidDomains: 'different' })).toMatchObject({ level: 'error', label: expect.stringContaining('4 checks') });
    expect(decide(base).label).toContain('not confirmed');
  });
  it('softens to probably fine when the other checks side with the billed broker', () => {
    expect(decide({ ...base, aiFoundNone: false, sequence: 'fits', logo: 'found' }).level).toBe('warning');
  });
  it('writes the steps on the outcome', () => {
    const o: InvoiceOutcome = { invoiceNo: '1', broker: 'A', level: 'error', kind: 'not_on_rc', message: 'x', compared: true };
    expect(withDeepCheck(o, [{ title: 't', status: 'fail', detail: 'd' }], decide(base)).audit).toHaveLength(1);
  });
});

describe('what the paid invoices show', () => {
  const base = { aiFoundSystemDomain: false, aiFoundNone: false, sequence: 'unknown', paidDomains: 'unknown', logo: 'none' } as const;
  it('a number on the rate con that follows the paid ones settles the sequence', () => {
    expect(sequenceFit('5949726', ['3890497', '3675038', '3249341', '3600000'], ['5949726', '3911111']).status).toBe('fits');
  });
  it('the same domains as the broker\'s paid rate cons make it probably fine, even with the logo missing', () => {
    expect(decide({ ...base, paidDomains: 'same', sequence: 'unlike', logo: 'absent' }).level).toBe('warning');
    expect(decide({ ...base, paidDomains: 'same' }).label).toBe('Probably fine');
  });
});

import { basicAudit } from '@/lib/deepCheck';
describe('basicAudit', () => {
  it('says why a broker that is not set up could not be compared', () => {
    const o: InvoiceOutcome = { invoiceNo: '3799', broker: 'TMC LOGISTICS', level: 'warning', kind: 'not_set_up', message: 'x', compared: true, found: ['tmclogistics.com', 'tmctrans.com'] };
    const steps = basicAudit(o);
    expect(steps[0]).toMatchObject({ status: 'skipped' });
    expect(steps[0].detail).toContain('no approved domain');
    expect(steps[0].detail).toContain('tmclogistics.com');
  });
  it('keeps the steps a deeper look wrote', () => {
    const audit = [{ title: 'x', status: 'pass' as const, detail: 'y' }];
    expect(basicAudit({ invoiceNo: '1', broker: 'A', level: 'error', message: '', compared: true, audit })).toBe(audit);
  });
});

import { relationship, similarBrokers } from '@/lib/deepCheck';
describe('the client and the broker', () => {
  it('is established with several paid invoices, thin with one or two, new with none', () => {
    expect(relationship({ paid: 5, open: 1, older: 0 }, 'AFN').status).toBe('established');
    expect(relationship({ paid: 2, open: 0, older: 0 }, 'AFN').status).toBe('thin');
    expect(relationship({ paid: 0, open: 3, older: 0 }, 'AFN').status).toBe('new');
    expect(relationship({ paid: 0, open: 0, older: 0 }, 'AFN').detail).toContain('first time');
  });
  it('counts older paid invoices as history', () => {
    expect(relationship({ paid: 1, open: 0, older: 4 }, 'AFN').status).toBe('established');
  });
});

describe('similar brokers', () => {
  const known = [
    { key: 'arrive', name: 'ARRIVE LOGISTICS' },
    { key: 'arrive2', name: 'Arrive Logistics, Inc.' },
    { key: 'echo', name: 'ECHO GLOBAL LOGISTICS INC' },
    { key: 'zip', name: 'ZIPLINE LOGISTICS, LLC' },
  ];
  it('finds a broker that shares the company word or the same letters', () => {
    expect(similarBrokers(known, ['ARRIVE LOGISTICS'], ['arrive']).map((k) => k.key)).toEqual(['arrive2']);
    expect(similarBrokers(known, ['ZIP LINE LOGISTICS'], []).map((k) => k.key)).toContain('zip');
  });
  it('ignores brokers that only share a generic word', () => {
    expect(similarBrokers(known, ['TMC LOGISTICS'], [])).toEqual([]);
  });
});

describe('the wider record', () => {
  const base = { aiFoundSystemDomain: false, aiFoundNone: true, sequence: 'unknown', paidDomains: 'unknown', logo: 'none' } as const;
  it('a first-time broker and earlier wrong ones add up against', () => {
    expect(decide({ ...base, relationship: 'new', markedWrong: 3 }).against).toBe(4);
  });
  it('an established broker supports it', () => {
    expect(decide({ ...base, aiFoundNone: false, relationship: 'established', paidDomains: 'same' }).level).toBe('warning');
  });
});

describe('the broker\'s own name on a rate con with no email', () => {
  const base = { aiFoundSystemDomain: false, aiFoundNone: false, sequence: 'unknown', paidDomains: 'unknown', logo: 'none', nameMatches: true } as const;
  it('is settled when the load, history and logo agree', () => {
    expect(decide({ ...base, sequence: 'fits', relationship: 'established', logo: 'found' }).level).toBe('ok');
  });
  it('stays amber, never red, when the other checks cannot settle it', () => {
    const v = decide({ ...base, relationship: 'new', sequence: 'unlike', logo: 'absent' });
    expect(v.level).toBe('warning');
    expect(v.label).toContain('not confirmed');
  });
});

import { matchSummary } from '@/lib/deepCheck';
describe('matchSummary', () => {
  const none = { aiFoundSystemDomain: false, aiFoundNone: false, sequence: 'unknown', paidDomains: 'unknown', logo: 'none', nameMatches: true } as const;
  it('says what is for it, against it and what could not be checked', () => {
    const e = { ...none, sequence: 'unlike' as const, relationship: 'thin' as const };
    const step = matchSummary(e, decide(e));
    expect(step.detail).toContain('Not matched.');
    expect(step.detail).toContain('the rate con names this broker');
    expect(step.detail).toContain('the load number is unlike');
    expect(step.detail).toContain('no logo saved');
  });
  it('says matched when the verdict is settled', () => {
    const e = { ...none, sequence: 'fits' as const, relationship: 'established' as const, logo: 'found' as const };
    expect(matchSummary(e, decide(e))).toMatchObject({ status: 'pass', detail: expect.stringContaining('Matched.') });
  });
});

describe('a scan row says why the AI did not read it', () => {
  it('names the reason in its steps', () => {
    const o: InvoiceOutcome = { invoiceNo: '2214', broker: 'TQL', level: 'warning', kind: 'scan', message: 'scan', compared: false, aiSkipped: 'no page picture could be drawn from the documents.' };
    const last = basicAudit(o).at(-1)!;
    expect(last).toMatchObject({ status: 'skipped' });
    expect(last.detail).toContain('no page picture could be drawn');
  });
});
