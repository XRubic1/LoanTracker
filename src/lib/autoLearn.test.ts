import { describe, expect, it } from 'vitest';
import {
  busiestFirst,
  crawlCarrier,
  ledgerRow,
  SUPABASE_STOP,
  ViaSupabaseError,
  type BrokerOutcome,
  type CrawlBroker,
  type CrawlOptions,
  type CrawlSteps,
} from '@/lib/autoLearn';
import type { ReadPage } from '@/lib/batchReading';
import type { AutoApproval, InvoiceRead } from '@/lib/learningTypes';

interface Inv {
  invoiceKey: number;
  invoiceNo: string;
}

const BROKERS: CrawlBroker[] = [
  { name: 'Small Freight', invoices: 3 },
  { name: 'Big Broker', invoices: 40 },
  { name: 'Mid Logistics', invoices: 12 },
];

/** A made-up portal: each broker has the given number of paid invoices, newest first, keys counting down. */
function world(counts: Record<string, number>, ledger: InvoiceRead[] = []) {
  const saved: InvoiceRead[] = [...ledger];
  const events: string[] = [];
  const approvedWith: { broker: string; reads: number; keys: number[] }[] = [];
  const bad = new Set<number>();
  const badBrokers = new Set<string>();
  const viaSupabase = new Set<number>();
  const learnOrder: string[] = [];
  const startKey = (name: string) => ({ 'Small Freight': 1000, 'Big Broker': 2000, 'Mid Logistics': 3000 })[name as 'Big Broker'];
  const steps: CrawlSteps<Inv, null> = {
    brokers: async () => BROKERS.filter((b) => b.name in counts),
    ledger: async () => [...saved],
    invoices: async (broker) => {
      if (badBrokers.has(broker.name)) throw new Error('The portal search failed');
      return Array.from({ length: counts[broker.name] ?? 0 }, (_, i) => ({
        invoiceKey: startKey(broker.name) + (counts[broker.name] - i),
        invoiceNo: `${broker.name[0]}${i}`,
      }));
    },
    learn: async (broker, invoice) => {
      learnOrder.push(`${broker.name}#${invoice.invoiceKey}`);
      if (bad.has(invoice.invoiceKey)) throw new Error('The PDF could not be opened');
      return {
        viaSupabase: viaSupabase.has(invoice.invoiceKey),
        kept: null,
        read: {
          accountId: 7,
          invoiceKey: invoice.invoiceKey,
          invoiceNo: invoice.invoiceNo,
          brokerKey: broker.name.toLowerCase(),
          brokerName: broker.name,
          paid: true,
          readable: true,
          domains: ['acme.com'],
        },
      };
    },
    save: async (broker, learned) => {
      events.push(`save ${broker.name} ${learned.length}`);
      saved.push(...learned.map((l) => l.read));
    },
    approve: async (reads, broker) => {
      events.push(`approve ${broker.name}`);
      approvedWith.push({ broker: broker.name, reads: reads.length, keys: reads.map((r) => r.invoiceKey) });
      return broker.name === 'Big Broker'
        ? [{ brokerKey: 'big broker', brokerName: broker.name, domain: 'acme.com', invoices: 10, of: 10 } satisfies AutoApproval]
        : [];
    },
  };
  return { steps, saved, events, approvedWith, bad, badBrokers, viaSupabase, learnOrder };
}

const run = async (steps: CrawlSteps<Inv, null>, extra: Partial<CrawlOptions> = {}) => {
  const outcomes: BrokerOutcome[] = [];
  const result = await crawlCarrier(steps, { perBroker: 10, stopped: () => false, onBroker: (o) => outcomes.push(o), ...extra });
  return { result, outcomes };
};

describe('crawlCarrier', () => {
  it('goes through the brokers busiest first', async () => {
    const w = world({ 'Small Freight': 3, 'Big Broker': 40, 'Mid Logistics': 12 });
    const { result, outcomes } = await run(w.steps);
    expect(outcomes.map((o) => o.broker.name)).toEqual(['Big Broker', 'Mid Logistics', 'Small Freight']);
    expect(result.ended).toBe('finished');
    expect(busiestFirst([{ name: 'B', invoices: 1 }, { name: 'A', invoices: 1 }]).map((b) => b.name)).toEqual(['A', 'B']);
  });

  it('reads only the next N paid invoices of each broker, newest first', async () => {
    const w = world({ 'Small Freight': 3, 'Big Broker': 40, 'Mid Logistics': 12 });
    const { outcomes } = await run(w.steps, { perBroker: 10 });
    expect(outcomes.map((o) => [o.broker.name, o.read])).toEqual([
      ['Big Broker', 10],
      ['Mid Logistics', 10],
      ['Small Freight', 3],
    ]);
    // Big Broker's invoice keys are 2000 + 40 down to 2000 + 31.
    const big = w.saved.filter((r) => r.brokerName === 'Big Broker').map((r) => r.invoiceKey).sort((a, b) => b - a);
    expect(big).toEqual(Array.from({ length: 10 }, (_, i) => 2040 - i));
    expect(outcomes[0].domains).toEqual(['acme.com']);
    expect(outcomes[0].paid).toBe(40);
  });

  it('skips what the ledger already holds', async () => {
    const done = (key: number): InvoiceRead => ({
      accountId: 7, invoiceKey: key, invoiceNo: 'x', brokerKey: 'big broker', brokerName: 'Big Broker', paid: true, readable: true, domains: [],
    });
    // The newest three of Big Broker (2040, 2039, 2038) were read before.
    const w = world({ 'Big Broker': 40 }, [done(2040), done(2039), done(2038)]);
    const { outcomes } = await run(w.steps, { perBroker: 5 });
    expect(outcomes[0]).toMatchObject({ read: 5, alreadyRead: 3 });
    expect(w.learnOrder.map((l) => Number(l.split('#')[1])).sort((a, b) => b - a)).toEqual([2037, 2036, 2035, 2034, 2033]);
    expect(w.learnOrder.some((l) => /#20(40|39|38)$/.test(l))).toBe(false);
    expect(w.learnOrder).toHaveLength(5);
  });

  it('carries on after a failed invoice and counts it', async () => {
    const w = world({ 'Big Broker': 5, 'Mid Logistics': 2 });
    w.bad.add(2003);
    const failures: string[] = [];
    const { outcomes, result } = await run(w.steps, { onFailure: (f) => failures.push(`${f.broker}/${f.invoiceNo}: ${f.reason}`) });
    expect(outcomes[0]).toMatchObject({ broker: { name: 'Big Broker' }, read: 4, failed: 1, status: 'partly' });
    expect(outcomes[0].message).toContain('The PDF could not be opened');
    expect(failures).toHaveLength(1);
    // Not in the ledger, so a later pass tries it again.
    expect(w.saved.some((r) => r.invoiceKey === 2003)).toBe(false);
    expect(outcomes[1]).toMatchObject({ read: 2, status: 'done' });
    expect(result.ended).toBe('finished');
  });

  it('carries on after a failed broker', async () => {
    const w = world({ 'Big Broker': 5, 'Mid Logistics': 2, 'Small Freight': 1 });
    w.badBrokers.add('Big Broker');
    const { outcomes, result } = await run(w.steps);
    expect(outcomes.map((o) => o.status)).toEqual(['failed', 'done', 'done']);
    expect(outcomes[0].message).toBe('The portal search failed');
    expect(outcomes[1].read).toBe(2);
    expect(result.ended).toBe('finished');
  });

  it('stops when asked, after the invoice being read, and saves what was read', async () => {
    const w = world({ 'Big Broker': 10, 'Mid Logistics': 5 });
    let reading = 0;
    const steps = { ...w.steps, learn: async (b: CrawlBroker, i: Inv) => (++reading, w.steps.learn(b, i)) };
    const { outcomes, result } = await run(steps, { atOnce: 1, saveEvery: 100, stopped: () => reading >= 4 });
    expect(result.ended).toBe('stopped');
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]).toMatchObject({ read: 4, status: 'partly' });
    expect(w.saved).toHaveLength(4);
    expect(w.events).toEqual(['save Big Broker 4', 'approve Big Broker']);
  });

  it('saves the ledger every few invoices, not only at the end of a broker', async () => {
    const w = world({ 'Big Broker': 7 });
    await run(w.steps, { atOnce: 1, saveEvery: 3 });
    expect(w.events.filter((e) => e.startsWith('save'))).toEqual(['save Big Broker 3', 'save Big Broker 3', 'save Big Broker 1']);
  });

  it('stops the whole run when documents come through Supabase', async () => {
    const w = world({ 'Big Broker': 6, 'Mid Logistics': 5 });
    w.viaSupabase.add(2005);
    const { outcomes, result } = await run(w.steps, { atOnce: 1 });
    expect(result).toEqual({ ended: 'supabase', message: SUPABASE_STOP });
    // The invoice already read is kept, no further invoice or broker is started.
    expect(outcomes).toHaveLength(1);
    expect(w.saved.map((r) => r.invoiceKey)).toEqual([2006, 2005]);
    expect(w.learnOrder).toHaveLength(2);
  });

  it('stops when a failed invoice had come through Supabase too', async () => {
    const w = world({ 'Big Broker': 6, 'Mid Logistics': 5 });
    const steps = { ...w.steps, learn: async (): Promise<never> => { throw new ViaSupabaseError('The PDF could not be opened'); } };
    const { outcomes, result } = await run(steps, { atOnce: 1 });
    expect(result.ended).toBe('supabase');
    expect(outcomes).toHaveLength(1);
  });

  it('stops when the ledger cannot be saved', async () => {
    const w = world({ 'Big Broker': 6, 'Mid Logistics': 5 });
    const steps = { ...w.steps, save: async () => { throw new Error('Broker learning is not set up yet'); } };
    const { outcomes, result } = await run(steps, { atOnce: 1 });
    expect(result.ended).toBe('save');
    expect(result.message).toContain('not set up yet');
    expect(outcomes).toHaveLength(1);
  });

  it('reads the next N on a second pass', async () => {
    const w = world({ 'Big Broker': 25, 'Mid Logistics': 12 });
    const first = await run(w.steps, { perBroker: 10 });
    expect(first.outcomes.map((o) => o.read)).toEqual([10, 10]);
    const second = await run(w.steps, { perBroker: 10 });
    expect(second.outcomes.map((o) => [o.read, o.alreadyRead])).toEqual([[10, 10], [2, 10]]);
    const third = await run(w.steps, { perBroker: 10 });
    expect(third.outcomes.map((o) => [o.read, o.alreadyRead])).toEqual([[5, 20], [0, 12]]);
    expect(third.outcomes[1].message).toBe('Nothing new to read');
    expect(new Set(w.saved.map((r) => r.invoiceKey)).size).toBe(37);
    expect(w.saved).toHaveLength(37);
  });

  it('asks for approval after each broker with every read so far, and reports what was approved', async () => {
    const w = world({ 'Big Broker': 4, 'Mid Logistics': 3, 'Small Freight': 2 });
    const { outcomes } = await run(w.steps);
    expect(w.approvedWith.map((a) => [a.broker, a.reads])).toEqual([
      ['Big Broker', 4],
      ['Mid Logistics', 7],
      ['Small Freight', 9],
    ]);
    // The save of a broker comes before its approval.
    expect(w.events.indexOf('save Big Broker 3')).toBeLessThan(w.events.indexOf('approve Big Broker'));
    expect(outcomes[0].approved.map((a) => a.domain)).toEqual(['acme.com']);
    expect(outcomes[1].approved).toEqual([]);
  });

  it('includes the earlier ledger in what approval sees', async () => {
    const before: InvoiceRead = {
      accountId: 7, invoiceKey: 1, invoiceNo: 'old', brokerKey: 'zed', brokerName: 'Zed', paid: true, readable: true, domains: ['zed.com'],
    };
    const w = world({ 'Big Broker': 2 }, [before]);
    await run(w.steps);
    expect(w.approvedWith[0].keys).toContain(1);
    expect(w.approvedWith[0].reads).toBe(3);
  });

  it('keeps going when the approval itself fails', async () => {
    const w = world({ 'Big Broker': 2, 'Mid Logistics': 2 });
    const steps = { ...w.steps, approve: async (): Promise<AutoApproval[]> => { throw new Error('no table'); } };
    const { outcomes, result } = await run(steps);
    expect(outcomes).toHaveLength(2);
    expect(outcomes[0].message).toContain('Automatic approval failed: no table');
    expect(result.ended).toBe('finished');
  });

  it('never has more than the set number of invoices open at once', async () => {
    const w = world({ 'Big Broker': 9 });
    let open = 0;
    let most = 0;
    const steps = {
      ...w.steps,
      learn: async (b: CrawlBroker, i: Inv) => {
        open += 1;
        most = Math.max(most, open);
        await new Promise((r) => setTimeout(r, 1));
        open -= 1;
        return w.steps.learn(b, i);
      },
    };
    await run(steps, { atOnce: 2 });
    expect(most).toBe(2);
  });
});

describe('ledgerRow', () => {
  const sheet = (file: string, page: number, text: string): ReadPage => ({ file, page, lines: text.split('\n'), segments: [] });
  const invoice = sheet('0.pdf', 1, 'Invoice #1\nBill To: Zorvex Logistics LLC\nTotal $1,000.00\nbilling@blueroadtransport.com');
  const rateCon = sheet(
    'a.pdf',
    1,
    'Zorvex Logistics LLC\nRate Confirmation\nCarrier: Blue Road Transport LLC\nLoad #: 5566778\nTotal Rate: $1,000.00\nContact dispatch@zorvex-logistics.com\ndriver@gmail.com dispatch@blueroadtransport.com'
  );
  const base = {
    accountId: 7,
    invoice: { invoiceKey: 55, invoiceNo: '1001', balance: 0 },
    brokerName: 'Zorvex Logistics LLC',
    carrierName: 'Blue Road Transport LLC',
  };

  it('is readable with the broker domains, leaving out free mail and the carrier', () => {
    const row = ledgerRow({ ...base, pages: [invoice, rateCon] });
    expect(row).toMatchObject({
      accountId: 7,
      invoiceKey: 55,
      invoiceNo: '1001',
      brokerName: 'Zorvex Logistics LLC',
      paid: true,
      readable: true,
      domains: ['zorvex-logistics.com'],
    });
    expect(row.brokerKey).not.toBe('');
  });

  it('is not readable with no page after the invoice, or no documents', () => {
    expect(ledgerRow({ ...base, pages: [invoice] })).toMatchObject({ readable: false, domains: [] });
    expect(ledgerRow({ ...base, pages: null })).toMatchObject({ readable: false, domains: [] });
    expect(ledgerRow({ ...base, pages: [invoice, sheet('a.pdf', 1, '')] }).readable).toBe(false);
  });

  it('is not paid while something is owed', () => {
    expect(ledgerRow({ ...base, invoice: { ...base.invoice, balance: 120 }, pages: null }).paid).toBe(false);
  });
});
