/** What the AI used and what it costs. Pure (no database, no '@/' imports) so the edge functions can use it too. */

export interface AiUsage {
  model: string;
  input: number;
  output: number;
}

/** Dollars per million tokens (input, output): list prices, so the cost shown is an estimate. First match wins. */
const PRICES: [prefix: string, input: number, output: number][] = [
  ['gpt-4o-mini', 0.15, 0.6],
  ['gpt-4o', 2.5, 10],
  ['gpt-4.1-mini', 0.4, 1.6],
  ['gpt-4.1', 2, 8],
  ['claude-haiku', 1, 5],
  ['claude-sonnet', 3, 15],
  ['claude-opus', 15, 75],
];

/** The estimated cost in dollars of one call; null for a model with no known price. */
export function costOf(usage: AiUsage): number | null {
  const price = PRICES.find(([prefix]) => usage.model.startsWith(prefix));
  return price ? (usage.input * price[1] + usage.output * price[2]) / 1_000_000 : null;
}

export interface UsageRow {
  model: string | null;
  calls: number;
  input: number;
  output: number;
  /** The cost saved with the run, when there is one. */
  cost?: number | null;
}

export interface UsageTotal {
  calls: number;
  input: number;
  output: number;
  cost: number;
  /** Runs whose model has no known price (their cost is not in the total). */
  unpriced: number;
}

/** Adds up runs: calls and tokens, and the cost (the saved one, else worked out from the model and tokens). */
export function totalUsage(rows: UsageRow[]): UsageTotal {
  const out: UsageTotal = { calls: 0, input: 0, output: 0, cost: 0, unpriced: 0 };
  for (const r of rows) {
    out.calls += r.calls;
    out.input += r.input;
    out.output += r.output;
    const cost = r.cost ?? (r.model ? costOf({ model: r.model, input: r.input, output: r.output }) : r.input + r.output === 0 ? 0 : null);
    if (cost == null) out.unpriced += 1;
    else out.cost += cost;
  }
  out.cost = Math.round(out.cost * 10000) / 10000;
  return out;
}

/** $0.42, or $0.0031 for tiny amounts. */
export function formatCost(cost: number): string {
  return cost >= 0.1 ? `$${cost.toFixed(2)}` : cost > 0 ? `$${cost.toFixed(4).replace(/0+$/, '').replace(/\.$/, '')}` : '$0';
}
