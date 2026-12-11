/** Open invoices sorted into age buckets (days since the invoice date). Pure. */
import { invoiceAge } from '@/lib/arAging';

export const BUCKETS = ['0-30', '31-45', '46-60', '61-90', '90+'] as const;
export type Bucket = (typeof BUCKETS)[number];

export const bucketOf = (days: number): Bucket => (days <= 30 ? '0-30' : days <= 45 ? '31-45' : days <= 60 ? '46-60' : days <= 90 ? '61-90' : '90+');

export interface BucketInvoice {
  balance: number;
  date: string;
}

export interface BucketSum {
  amount: number;
  count: number;
}

export type Buckets = Record<Bucket, BucketSum>;

export function bucketize(invoices: BucketInvoice[], today: string): Buckets {
  const out = Object.fromEntries(BUCKETS.map((b) => [b, { amount: 0, count: 0 }])) as Buckets;
  for (const i of invoices) {
    if (i.balance <= 0) continue;
    const b = out[bucketOf(invoiceAge(i.date, today))];
    b.amount += i.balance;
    b.count += 1;
  }
  return out;
}

/** Everything older than 45 days. */
export const overdueSum = (b: Buckets): BucketSum => ({
  amount: b['46-60'].amount + b['61-90'].amount + b['90+'].amount,
  count: b['46-60'].count + b['61-90'].count + b['90+'].count,
});

/** The saved A/R figure and the open invoices can differ by this much (in dollars) before it is worth a look. */
export const GAP_MIN = 50;

/** The saved A/R figure minus the open invoices read from the portal: a plus means the portal's balance is the higher. */
export const arGap = (savedArBalance: number, buckets: Buckets): number =>
  Math.round((savedArBalance - Object.values(buckets).reduce((total, part) => total + part.amount, 0)) * 100) / 100;
