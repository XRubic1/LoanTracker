/** The crawl and the automatic approval working together, with made-up brokers and a fake portal. */
import { describe, expect, it } from 'vitest';
import { approvalsFor } from '@/lib/autoConfirm';
import { crawlCarrier, type BrokerOutcome, type CrawlSteps } from '@/lib/autoLearn';
import type { InvoiceRead } from '@/lib/learningTypes';
import { brokerKey } from '@/lib/rateConRules';

interface Inv {
  invoiceKey: number;
  invoiceNo: string;
}

const CARRIER = 'Blue Road Trucking';

/** Axle: its own domain on 9 of 10 invoices. Zed: its domain on only 5 of 10. Both: a shared service on all. */
const DOMAINS: Record<string, (i: number) => string[]> = {
  'Axle Logistics': (i) => ['shared-tracking.example', ...(i < 9 ? ['axlefreight.example'] : [])],
  'Zed Freight': (i) => ['shared-tracking.example', ...(i < 5 ? ['zedfreight.example'] : [])],
};

function fakePortal() {
  const saved: InvoiceRead[] = [];
  const approved: string[] = [];
  const steps: CrawlSteps<Inv, null> = {
    brokers: async () => [
      { name: 'Zed Freight', invoices: 20 },
      { name: 'Axle Logistics', invoices: 30 },
    ],
    ledger: async () => [...saved],
    invoices: async (broker) =>
      Array.from({ length: 10 }, (_, i) => ({ invoiceKey: (broker.name === 'Axle Logistics' ? 100 : 200) + i, invoiceNo: `${i}` })),
    learn: async (broker, invoice) => ({
      viaSupabase: false,
      kept: null,
      read: {
        accountId: 1,
        invoiceKey: invoice.invoiceKey,
        invoiceNo: invoice.invoiceNo,
        brokerKey: brokerKey(broker.name),
        brokerName: broker.name,
        paid: true,
        readable: true,
        domains: DOMAINS[broker.name](invoice.invoiceKey % 100),
      },
    }),
    save: async (_broker, learned) => {
      saved.push(...learned.map((l) => l.read));
    },
    approve: async (reads) => {
      const found = approvalsFor(reads, [], CARRIER);
      approved.push(...found.map((a) => `${a.brokerName}:${a.domain} ${a.invoices}/${a.of}`));
      return found;
    },
  };
  return { steps, saved, approved };
}

describe('hands-off learning', () => {
  it('approves the domain that is on 9 of 10 invoices, and nothing it should not', async () => {
    const { steps, saved, approved } = fakePortal();
    const outcomes: BrokerOutcome[] = [];
    const end = await crawlCarrier(steps, { perBroker: 10, stopped: () => false, onBroker: (o) => outcomes.push(o) });

    expect(end.ended).toBe('finished');
    expect(outcomes.map((o) => o.broker.name)).toEqual(['Axle Logistics', 'Zed Freight']);
    expect(saved).toHaveLength(20);
    // Only Axle's own domain: Zed's is on half of its invoices, and the tracking service is on both brokers' invoices.
    expect(new Set(approved)).toEqual(new Set(['Axle Logistics:axlefreight.example 9/10']));
  });

  it('reads nothing twice on a second pass', async () => {
    const { steps, saved } = fakePortal();
    await crawlCarrier(steps, { perBroker: 10, stopped: () => false, onBroker: () => {} });
    const again: BrokerOutcome[] = [];
    await crawlCarrier(steps, { perBroker: 10, stopped: () => false, onBroker: (o) => again.push(o) });
    expect(saved).toHaveLength(20);
    expect(again.every((o) => o.read === 0)).toBe(true);
  });
});
