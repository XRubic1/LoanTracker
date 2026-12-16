/** Which parts of a broker's score are worth reading. */
import type { BrokerScore } from '@/lib/riskScoring';

/** A measure that only says "there is none of this". "0 of 5 paid in time" is not one: that zero is the bad news. */
const NOTHING_THERE = /^(0 invoices?\b|0 open claim|\$0 open|Nothing open|Slow share 0% earlier, 0% recently)/;

/** The measures with something to say, the weakest first. */
export const riskReasons = (parameters: BrokerScore['parameters']): BrokerScore['parameters'] =>
  parameters.filter((p) => p.score !== null && !NOTHING_THERE.test(p.detail)).sort((a, b) => (a.score as number) - (b.score as number));
