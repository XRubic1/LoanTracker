import { describe, expect, it } from 'vitest';
import { checkBilling, readBatchInvoice, type ReadPage, type RuleBook } from '@/lib/batchReading';
import {
  checkBroker,
  checkLoad,
  cleanShape,
  describeShape,
  domainWarning,
  fitsShape,
  judgeDomain,
  loadShape,
  sightingsFrom,
  trustedDomains,
  withBrokerCheck,
  withoutDomainCheck,
  type BrokerFact,
  type FactStatus,
} from '@/lib/brokerKnowledge';
import { brokerKey } from '@/lib/rateConRules';

// Made-up brokers, carriers and numbers.
const BROKER = 'ZORVEX LOGISTICS LLC';
const CARRIER = 'BLUE ROAD TRANSPORT LLC';

const fact = (value: string, status: FactStatus = 'confirmed', more: Partial<BrokerFact> = {}): BrokerFact => ({
  brokerKey: 'zorvex logistics',
  brokerName: BROKER,
  kind: 'domain',
  value,
  status,
  invoices: 5,
  batches: 2,
  example: null,
  reviewedBy: null,
  ...more,
});
const otherBroker = (value: string, status: FactStatus = 'confirmed') =>
  fact(value, status, { brokerKey: 'quillhaul', brokerName: 'QUILLHAUL INC' });
const format = (value: string, status: FactStatus = 'confirmed') => fact(value, status, { kind: 'load_format' });

const judge = (domain: string, facts: BrokerFact[] = [], taught: string[] = [], hosts = [domain]) =>
  judgeDomain({ domain, hosts }, { brokerName: BROKER, carrierName: CARRIER, facts, taught });

describe('judging a domain', () => {
  it('verifies only what a person confirmed or taught', () => {
    expect(judge('zorvex.com', [fact('zorvex.com')]).status).toBe('verified');
    expect(judge('zorvex.com', [], ['zorvex.com']).status).toBe('verified');
    expect(judge('zorvex.com').status).toBe('unverified');
  });

  it('never trusts a candidate, however often it was seen', () => {
    const seen = [fact('zorvex.com', 'candidate', { invoices: 500, batches: 90 })];
    expect(judge('zorvex.com', seen).status).toBe('unverified');
    expect(trustedDomains(BROKER, seen, [])).toEqual([]);
  });

  it('flags a misspelling of a confirmed domain and says which', () => {
    expect(judge('zorvx.com', [fact('zorvex.com')])).toEqual({
      domain: 'zorvx.com',
      status: 'lookalike',
      detail: 'Looks like zorvex.com: spelled 1 letter differently',
    });
    expect(judge('zorvex.net', [fact('zorvex.com')]).status).toBe('lookalike');
    expect(judge('zorvex-freight.com', [], ['zorvex.com']).status).toBe('lookalike');
  });

  it('accepts a second domain once it is confirmed too', () => {
    const facts = [fact('zorvex.com'), fact('zorvex.net')];
    expect(judge('zorvex.net', facts).status).toBe('verified');
  });

  it('is not cleared by teaching an imitation of a confirmed domain', () => {
    expect(judge('zorvx.com', [fact('zorvex.com')], ['zorvx.com']).status).toBe('lookalike');
  });

  it('lets a rejection overrule teaching', () => {
    const facts = [fact('zorvx.com', 'rejected')];
    expect(judge('zorvx.com', facts, ['zorvx.com']).status).toBe('rejected');
    expect(trustedDomains(BROKER, facts, ['zorvx.com'])).toEqual([]);
  });

  it('flags a domain rejected for any broker', () => {
    expect(judge('bad-site.com', [otherBroker('bad-site.com', 'rejected')]).status).toBe('rejected');
  });

  it('still flags an imitation that was only ignored', () => {
    expect(judge('zorvx.com', [fact('zorvex.com'), fact('zorvx.com', 'ignored')]).status).toBe('lookalike');
    expect(judge('loadtracker.com', [fact('zorvex.com'), fact('loadtracker.com', 'ignored')]).status).toBe('ignored');
  });

  it('flags unusual characters even with nothing known', () => {
    expect(judge('zоrvex.com').status).toBe('unusual');
  });

  it('flags the known address used inside another', () => {
    const verdict = judge('secure-pay.net', [fact('zorvex.com')], [], ['zorvex.com.secure-pay.net']);
    expect(verdict.status).toBe('lookalike');
  });

  it('compares with every broker’s confirmed domains', () => {
    expect(judge('quilhaul.com', [otherBroker('quillhaul.com')]).status).toBe('lookalike');
    expect(judge('quillhaul.com', [otherBroker('quillhaul.com')])).toMatchObject({ status: 'other-broker', detail: 'Confirmed for QUILLHAUL INC' });
  });

  it('marks free mail and the carrier’s own domain', () => {
    expect(judge('gmail.com').status).toBe('free');
    expect(judge('blueroadtransport.com').status).toBe('carrier');
  });

  it('doubts a rare spelling beside a usual one, before anything is confirmed', () => {
    const facts = [fact('zorvex.com', 'candidate', { invoices: 40 }), fact('zorvax.com', 'candidate', { invoices: 1 })];
    expect(judge('zorvax.com', facts).status).toBe('doubtful');
    // The usual one is not doubted because of the rare one, and is still not trusted.
    expect(judge('zorvex.com', facts).status).toBe('unverified');
  });

  it('doubts a misspelling of the broker’s own name when nothing is confirmed', () => {
    expect(judge('zorvx.com')).toMatchObject({ status: 'doubtful', detail: 'Spelled unlike “zorvex” in the broker’s name' });
    expect(judge('zorvexlogistics.com').status).toBe('unverified');
  });

  it('warns in the review list about an imitation', () => {
    const facts = [fact('zorvex.com'), fact('zorvx.com', 'candidate')];
    expect(domainWarning(facts[1], facts)).toContain('Looks like zorvex.com');
    expect(domainWarning(facts[0], facts)).toBeNull();
    // Still shown once someone has confirmed it by mistake.
    expect(domainWarning(fact('zorvx.com'), [fact('zorvex.com'), fact('zorvx.com')])).toContain('Looks like zorvex.com');
  });
});

describe('load numbers', () => {
  it('describes the shape, keeping a leading prefix', () => {
    expect(loadShape('5551234')).toBe('#######');
    expect(loadShape('t00123456')).toBe('T########');
    expect(loadShape('ZX-20481-A')).toBe('ZX-#####-@');
    expect(loadShape('#778899')).toBe('######');
    expect(loadShape('PENDING')).toBeNull();
    expect(loadShape('1234 / 5678')).toBeNull();
    expect(describeShape('T########')).toBe('“T”, 8 digits');
  });

  it('says whether a number fits', () => {
    expect(fitsShape('5559999', '#######')).toBe(true);
    expect(fitsShape('555999', '#######')).toBe(false);
    expect(fitsShape('T00999999', 'T########')).toBe(true);
    expect(fitsShape('R00999999', 'T########')).toBe(false);
    expect(fitsShape('R00999999', '@########')).toBe(true);
    expect(fitsShape('12.4', '##.#')).toBe(true);
    expect(fitsShape('1224', '##.#')).toBe(false);
    expect(cleanShape(' ab-#### ')).toBe('AB-####');
    expect(cleanShape('ABCD')).toBeNull();
  });

  it('judges only against confirmed formats', () => {
    expect(checkLoad('123456', null, [format('#######', 'candidate')]).status).toBe('unknown');
    expect(checkLoad('123456', null, [format('#######')]).status).toBe('misfit');
    expect(checkLoad('1234567', null, [format('#######'), format('T####')]).status).toBe('fits');
    expect(checkLoad('', '1234567', [format('#######')]).status).toBe('fits');
    expect(checkLoad('', null, [format('#######')]).status).toBe('unknown');
    expect(checkLoad('123456', null, [format('######', 'rejected')]).status).toBe('misfit');
  });
});

const sheet = (file: string, text: string): ReadPage => ({ file, page: 1, lines: text.split('\n'), segments: [] });
const invoice = sheet('0.pdf', 'Invoice #1\nBill To: Zorvex Logistics LLC\nTotal $1,000.00\nbilling@invoice-only.com');
const rateCon = (email: string) =>
  sheet(
    'a.pdf',
    `Zorvex Logistics LLC\nRate Confirmation\nCarrier: Blue Road Transport LLC\nLoad #: 5566778\nTotal Rate: $1,000.00\nContact ${email}\ndriver@gmail.com dispatch@blueroadtransport.com`
  );
const billed = { load: '5566778', amount: 1000, broker: BROKER, carrier: CARRIER };

const run = (email: string, facts: BrokerFact[], rules: RuleBook = {}, load = billed.load) => {
  const pages = [invoice, rateCon(email)];
  const reading = readBatchInvoice(pages, BROKER, CARRIER, rules, load)!;
  const broker = checkBroker({
    pages,
    brokerName: BROKER,
    carrierName: CARRIER,
    portalLoad: load,
    rateConLoad: reading.rateCon.load,
    facts,
    rules,
  });
  const billing = checkBilling(withoutDomainCheck(reading), { ...billed, load });
  return { pages, reading, broker, check: withBrokerCheck(billing, broker) };
};

describe('checking an invoice', () => {
  it('passes a confirmed broker', () => {
    const { broker, check } = run('sam@zorvex.com', [fact('zorvex.com'), format('#######')]);
    expect(broker.status).toBe('verified');
    expect(broker.load.status).toBe('fits');
    expect(check.status).toBe('match');
  });

  it('reads the rate con pages only, not the invoice', () => {
    expect(run('sam@zorvex.com', []).broker.domains.map((d) => d.domain)).toEqual(['blueroadtransport.com', 'gmail.com', 'zorvex.com']);
  });

  it('shows an unlearned broker as unverified without failing the billing', () => {
    const { broker, check } = run('sam@zorvex.com', []);
    expect(broker.status).toBe('unverified');
    expect(check.status).toBe('match');
  });

  it('does not pass a possible misspelling before anything is confirmed', () => {
    const { broker, check } = run('sam@zorvx.com', []);
    expect(broker.status).toBe('doubtful');
    expect(check).toMatchObject({ status: 'unverified', problems: [] });
  });

  it('fails an invoice with a misspelled domain', () => {
    const { broker, check } = run('sam@zorvx.com', [fact('zorvex.com')]);
    expect(broker.status).toBe('suspect');
    expect(check.status).toBe('mismatch');
    expect(check.problems).toEqual([
      'Email domain: zorvx.com. Looks like zorvex.com: spelled 1 letter differently',
      'Email domain: zorvex.com is not on the RC',
    ]);
  });

  it('fails a look-alike even when the real domain is there as well', () => {
    const { broker, check } = run('sam@zorvex.com pay@zorvex.co', [fact('zorvex.com')]);
    expect(broker.status).toBe('suspect');
    expect(check.status).toBe('mismatch');
  });

  it('fails when none of the known domains is on the rate con', () => {
    const { broker, check } = run('sam@unrelated.com', [fact('zorvex.com')]);
    expect(broker.status).toBe('missing');
    expect(check.status).toBe('mismatch');
  });

  it('uses domains taught on the page, and any confirmed one counts', () => {
    const rules: RuleBook = { 'zorvex logistics': { domain: { label: null, inline: false, dx: 0, dy: 0, x: 0, y: 0, page: 1, value: 'zorvex.com' } } };
    expect(run('sam@zorvex.com', [], rules).broker.status).toBe('verified');
    // The older check would call the second domain missing the taught one.
    const second = run('sam@zorvexship.com', [fact('zorvexship.com')], rules);
    expect(second.broker.status).toBe('verified');
    expect(second.check.status).toBe('match');
  });

  it('asks for a look at an unusual load number', () => {
    const { broker, check } = run('sam@zorvex.com', [fact('zorvex.com'), format('T########')]);
    expect(broker.load.status).toBe('misfit');
    expect(check.status).toBe('unverified');
  });
});

describe('what an invoice teaches', () => {
  const learn = (portalLoad: string, email = 'sam@zorvex.com') => {
    const pages = [invoice, rateCon(email)];
    const reading = readBatchInvoice(pages, BROKER, CARRIER, {}, portalLoad);
    return sightingsFrom({ pages, brokerName: BROKER, carrierName: CARRIER, portalLoad, reading });
  };

  it('notes the broker’s domains and load shape, without any status', () => {
    expect(learn('5566778')).toEqual([
      { brokerKey: 'zorvex logistics', brokerName: BROKER, kind: 'domain', value: 'zorvex.com', example: null },
      { brokerKey: 'zorvex logistics', brokerName: BROKER, kind: 'load_format', value: '#######', example: '5566778' },
    ]);
  });

  it('learns no load shape unless the portal’s number is on the rate con', () => {
    expect(learn('999000111').map((s) => s.kind)).toEqual(['domain']);
    expect(learn('').map((s) => s.kind)).toEqual(['domain']);
  });

  it('notes an imitation too, so it can be reviewed and rejected', () => {
    expect(learn('', 'sam@zorvx.com').map((s) => s.value)).toEqual(['zorvx.com']);
  });
});

describe('wrong broker', () => {
  const AXLE = 'AXLE LOGISTICS';
  const owned = (value: string, status: FactStatus, name: string) => fact(value, status, { brokerKey: brokerKey(name), brokerName: name });
  const afn = (value: string, status: FactStatus = 'confirmed', name = 'AFN LOGISTICS') => owned(value, status, name);
  const axle = (value: string, status: FactStatus = 'confirmed') => owned(value, status, AXLE);
  const check = (email: string, facts: BrokerFact[]) =>
    checkBroker({
      pages: [invoice, rateCon(email)],
      brokerName: AXLE,
      carrierName: CARRIER,
      portalLoad: '5566778',
      rateConLoad: '5566778',
      facts,
      rules: {},
    });

  it('warns when the rate con domain is confirmed for another broker, naming both', () => {
    const result = check('sam@afn.com', [axle('axlelogistics.com'), afn('afn.com')]);
    expect(result.status).toBe('suspect');
    expect(result.wrongBroker).toEqual([
      'Wrong broker? The rate con shows afn.com, which belongs to AFN LOGISTICS; this invoice is billed to AXLE LOGISTICS',
    ]);
    expect(result.problems).toContain(result.wrongBroker[0]);
  });

  it('names every broker the domain is confirmed for', () => {
    const result = check('sam@afn.com', [afn('afn.com'), afn('afn.com', 'confirmed', 'QUILLHAUL INC')]);
    expect(result.wrongBroker[0]).toContain('belongs to AFN LOGISTICS and QUILLHAUL INC');
    expect(result.status).toBe('suspect');
  });

  it('does not warn when the billed broker is one of the owners', () => {
    const result = check('sam@afn.com', [axle('afn.com'), afn('afn.com')]);
    expect(result.wrongBroker).toEqual([]);
    expect(result.status).toBe('verified');
  });

  it('does not warn when the billed broker\'s own domain is also on the rate con', () => {
    const result = check('sam@afn.com pay@axlelogistics.com', [axle('axlelogistics.com'), afn('afn.com')]);
    expect(result.wrongBroker).toEqual([]);
    expect(result.status).toBe('verified');
  });

  it('does not warn for the same company under another spelling', () => {
    const result = check('sam@afn.com', [afn('afn.com', 'confirmed', 'Axle Logistics, LLC')]);
    expect(result.wrongBroker).toEqual([]);
    expect(result.status).not.toBe('suspect');
  });

  it('does not warn when another broker only has the domain as a candidate, ignored or rejected', () => {
    for (const status of ['candidate', 'ignored'] as const) {
      const result = check('sam@afn.com', [afn('afn.com', status)]);
      expect(result.wrongBroker).toEqual([]);
      expect(result.status).not.toBe('suspect');
    }
  });

  it('leaves the review list warning as it was', () => {
    const facts = [axle('afn.com', 'candidate'), afn('afn.com')];
    expect(domainWarning(facts[0], facts)).toBe('Confirmed for AFN LOGISTICS');
  });
});
