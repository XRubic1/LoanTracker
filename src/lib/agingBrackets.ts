/** Open balance split by how long ago it was purchased, as the FactorSoft aging view lists it. Shared by the server and the page. */
export const AGING_BRACKETS = ['0-30', '31-45', '46-60', '61-90', '91+'] as const;

export type AgingBrackets = number[];

const UPPER = [30, 45, 60, 90];

/** The bracket an invoice of this age (in days since purchase) belongs to. */
export function bracketIndex(days: number): number {
  const i = UPPER.findIndex((limit) => days <= limit);
  return i === -1 ? UPPER.length : i;
}

const dayNumber = (iso: string) => Math.floor(Date.parse(`${iso.slice(0, 10)}T00:00:00Z`) / 86_400_000);

export interface OpenInvoice {
  client: string;
  balance: number;
  purchaseDate: string;
}

export interface ClientAging {
  client: string;
  brackets: AgingBrackets;
  total: number;
  invoices: number;
}

/** Open invoices grouped by client, biggest open balance first, with the totals row. */
export function agingByClient(invoices: OpenInvoice[], today: string): { clients: ClientAging[]; totals: AgingBrackets; total: number; invoices: number } {
  const now = dayNumber(today);
  const byClient = new Map<string, ClientAging>();
  const totals = AGING_BRACKETS.map(() => 0);
  let count = 0;
  for (const inv of invoices) {
    if (!(inv.balance > 0) || !inv.purchaseDate) continue;
    const i = bracketIndex(Math.max(0, now - dayNumber(inv.purchaseDate)));
    let row = byClient.get(inv.client);
    if (!row) byClient.set(inv.client, (row = { client: inv.client, brackets: AGING_BRACKETS.map(() => 0), total: 0, invoices: 0 }));
    row.brackets[i] += inv.balance;
    row.total += inv.balance;
    row.invoices += 1;
    totals[i] += inv.balance;
    count += 1;
  }
  const cents = (n: number) => Math.round(n * 100) / 100;
  const clients = [...byClient.values()].map((c) => ({ ...c, brackets: c.brackets.map(cents), total: cents(c.total) })).sort((a, b) => b.total - a.total || a.client.localeCompare(b.client));
  return { clients, totals: totals.map(cents), total: cents(totals.reduce((t, n) => t + n, 0)), invoices: count };
}
