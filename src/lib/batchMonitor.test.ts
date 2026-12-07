import { describe, expect, it } from 'vitest';
import type { BrokerCheck } from '@/lib/brokerKnowledge';
import {
  batchKey,
  businessDay,
  DEFAULT_WINDOW,
  inWindow,
  judgeBatch,
  judgeInvoice,
  nextRun,
  runDay,
  skopje,
  slotStart,
  type BatchResult,
  type DayBatch,
  type InvoiceOutcome,
  type MonitorSteps,
  withReread,
} from '@/lib/batchMonitor';

// Macedonia is UTC+1 in winter and UTC+2 in summer.
const winter = (time: string) => new Date(`2026-12-10T${time}:00+01:00`);
const summer = (time: string) => new Date(`2026-07-10T${time}:00+02:00`);

describe('Macedonia time and the window', () => {
  it('reads the clock in Macedonia, summer and winter', () => {
    expect(skopje(new Date('2026-12-10T16:00:00Z'))).toEqual({ date: '2026-12-10', minutes: 17 * 60 });
    expect(skopje(new Date('2026-07-10T15:00:00Z'))).toEqual({ date: '2026-07-10', minutes: 17 * 60 });
    // Just after midnight in Macedonia is still the evening before in UTC.
    expect(skopje(new Date('2026-12-10T23:30:00Z')).date).toBe('2026-12-11');
  });

  it('runs from 17:00 to 12:00 the next day, ends included, and not in between', () => {
    for (const time of ['17:00', '17:30', '23:30', '00:00', '08:00', '12:00']) expect(inWindow(winter(time)), time).toBe(true);
    for (const time of ['12:30', '14:00', '16:59']) expect(inWindow(winter(time)), time).toBe(false);
    expect(inWindow(summer('18:00'))).toBe(true);
    expect(inWindow(summer('13:00'))).toBe(false);
  });

  it('works for a window inside one day too', () => {
    const day = { start: '09:00', end: '17:00' };
    expect(inWindow(winter('09:00'), day)).toBe(true);
    expect(inWindow(winter('17:30'), day)).toBe(false);
    expect(inWindow(winter('03:00'), day)).toBe(false);
  });

  it('counts the morning after as the day the window began', () => {
    expect(businessDay(winter('18:00'))).toBe('2026-12-10');
    expect(businessDay(winter('00:30'))).toBe('2026-12-09');
    expect(businessDay(winter('11:59'))).toBe('2026-12-09');
    // Between the end and the next start, the day that is about to begin.
    expect(businessDay(winter('14:00'))).toBe('2026-12-10');
    expect(businessDay(winter('09:00'), { start: '09:00', end: '17:00' })).toBe('2026-12-10');
  });

  it('gives every computer the same 30-minute slot', () => {
    expect(slotStart(new Date('2026-12-10T16:07:31Z'))).toBe('2026-12-10T16:00:00.000Z');
    expect(slotStart(new Date('2026-12-10T16:29:59Z'))).toBe('2026-12-10T16:00:00.000Z');
    expect(slotStart(new Date('2026-12-10T16:30:00Z'))).toBe('2026-12-10T16:30:00.000Z');
  });

  it('finds the next run, inside the window or at its start', () => {
    expect(nextRun(winter('17:10'))?.toISOString()).toBe(winter('17:30').toISOString());
    expect(nextRun(winter('12:00'))?.toISOString()).toBe(winter('17:00').toISOString());
    expect(nextRun(winter('13:20'))?.toISOString()).toBe(winter('17:00').toISOString());
    expect(nextRun(winter('11:45'))?.toISOString()).toBe(winter('12:00').toISOString());
    expect(DEFAULT_WINDOW).toEqual({ start: '17:00', end: '12:00' });
  });
});

const check = (status: BrokerCheck['status'], problems: string[] = [], trusted: string[] = [], domains: string[] = []): BrokerCheck =>
  ({ brokerKey: 'acme', status, problems, trusted, domains: domains.map((domain) => ({ domain, status: 'unverified' })), wrongBroker: [] }) as unknown as BrokerCheck;

describe('judging an invoice', () => {
  const judge = (c: BrokerCheck | null, documents: 'read' | 'no_rate_con' | 'scan' | 'failed' = 'read') =>
    judgeInvoice({ invoiceNo: '4600', brokerName: ' Acme Freight ', documents, check: c });

  it('passes a verified broker', () => {
    expect(judge(check('verified'))).toMatchObject({ level: 'ok', compared: true, broker: 'Acme Freight' });
  });

  it('makes a mismatch an error, with the reason', () => {
    expect(judge(check('missing', ['Email domain: acme.com is not on the RC']))).toMatchObject({
      level: 'error',
      message: 'Email domain: acme.com is not on the RC',
    });
    expect(judge(check('suspect', ['Wrong broker? The rate con shows afn.com, which belongs to AFN LOGISTICS']))).toMatchObject({ level: 'error' });
    expect(judge(check('missing')).message).toContain('does not show');
  });

  it('makes a broker with no approved domain a warning that says so', () => {
    const out = judge(check('unverified', [], [], ['other.example']));
    expect(out).toMatchObject({ level: 'warning', compared: true });
    expect(out.message).toBe('Broker not set up: no approved email domain for Acme Freight; the RC shows other.example');
    expect(judge(check('doubtful')).level).toBe('warning');
  });

  it('only warns when there was nothing to compare', () => {
    for (const documents of ['scan', 'failed', 'no_rate_con'] as const) {
      expect(judge(null, documents), documents).toMatchObject({ level: 'warning', compared: false });
    }
  });

  it('judges a batch by its worst invoice', () => {
    const o = (level: InvoiceOutcome['level']): InvoiceOutcome => ({ invoiceNo: '1', broker: 'A', level, message: '', compared: true });
    expect(judgeBatch([o('ok'), o('ok')])).toBe('ok');
    expect(judgeBatch([o('ok'), o('warning')])).toBe('warning');
    expect(judgeBatch([o('warning'), o('error'), o('ok')])).toBe('error');
    expect(judgeBatch([])).toBe('ok');
  });
});

const batch = (no: number, status: string, invoices = 2): DayBatch => ({
  trans_key: no * 10,
  batch_no: no,
  status,
  check_amount: 3000,
  invoice_count: invoices,
  invoices: Array.from({ length: invoices }, (_, i) => ({ invoice_key: no * 100 + i, invoice_no: `${no}-${i}`, customer: 'Acme Freight', amount: 1500 })),
});

function fake(days: Record<number, DayBatch[]>, bad: Record<number, InvoiceOutcome['level']> = {}) {
  const saved: BatchResult[] = [];
  const asked: string[] = [];
  const steps: MonitorSteps = {
    batches: async (account, day) => {
      asked.push(`${account.label}@${day}`);
      if (!(account.id in days)) throw new Error('Portal login failed');
      return days[account.id];
    },
    checkBatch: async (_account, b) => {
      if (b.batch_no === 666) throw new Error('Could not read it');
      return b.invoices.map((i) => ({ invoiceNo: i.invoice_no, broker: i.customer, level: bad[b.batch_no] ?? 'ok', message: bad[b.batch_no] ? 'Email domain: a.com is not on the RC' : '', compared: true }));
    },
    save: async (r) => void saved.push(r),
  };
  return { steps, saved, asked };
}

const accounts = [
  { id: 1, label: 'Blue Road' },
  { id: 2, label: 'Green Line' },
  { id: 3, label: 'Down Carrier' },
];
const base = { recheck: false, stopped: () => false };

describe('running a day', () => {
  it('also reads batches still on their way, but only with an amount above zero', async () => {
    const withAmount = (no: number, status: string, amount: number): DayBatch => ({ ...batch(no, status), check_amount: amount });
    const { steps, saved } = fake({
      1: [
        withAmount(10, 'Ready to purchase', 500),
        withAmount(11, 'APPROVAL REQUIRED', 500),
        withAmount(12, 'IN-USE', 500),
        withAmount(13, 'Verification required', 500),
        withAmount(14, 'Ready to purchase', 0),
        withAmount(15, 'Verification required', 0),
        withAmount(16, 'Pending', 500),
      ],
    });
    const waiting: number[] = [];
    await runDay([accounts[0]], '2026-12-10', steps, { ...base, checked: new Set(), onWaiting: (_a, b) => waiting.push(b.batch_no) });
    expect(saved.map((r) => r.batchNo)).toEqual([10, 11, 12, 13]);
    expect(waiting).toEqual([14, 15, 16]);
  });

  it('checks only processed batches of every carrier and says which are waiting', async () => {
    const { steps, saved } = fake({ 1: [batch(10, 'PROCESSED'), batch(11, 'Pending')], 2: [batch(20, 'processed')], 3: [] });
    const waiting: number[] = [];
    const summary = await runDay(accounts, '2026-12-10', steps, { ...base, checked: new Set(), onWaiting: (_a, b) => waiting.push(b.batch_no) });
    expect(summary).toMatchObject({ carriers: 3, checked: 2, waiting: 1, alreadyChecked: 0, failed: 0 });
    expect(saved.map((r) => r.batchNo)).toEqual([10, 20]);
    expect(waiting).toEqual([11]);
  });

  it('shows an error for a batch with a mismatch and keeps what is wrong', async () => {
    const { steps, saved } = fake({ 1: [batch(10, 'PROCESSED', 3)], 2: [], 3: [] }, { 10: 'error' });
    await runDay(accounts, '2026-12-10', steps, { ...base, checked: new Set() });
    expect(saved[0]).toMatchObject({ status: 'error', invoices: 3, compared: 3, accountLabel: 'Blue Road', day: '2026-12-10', checkAmount: 3000 });
    expect(saved[0].problems).toHaveLength(3);
  });

  it('leaves checked batches alone, unless asked to check them again', async () => {
    const world = () => fake({ 1: [batch(10, 'PROCESSED')], 2: [], 3: [] });
    const checked = new Set([batchKey(1, 10)]);
    const a = world();
    expect(await runDay(accounts, '2026-12-10', a.steps, { ...base, checked })).toMatchObject({ checked: 0, alreadyChecked: 1 });
    expect(a.saved).toHaveLength(0);
    const b = world();
    expect(await runDay(accounts, '2026-12-10', b.steps, { ...base, checked, recheck: true })).toMatchObject({ checked: 1, alreadyChecked: 0 });
  });

  it('carries on after a carrier or a batch fails', async () => {
    const { steps, saved } = fake({ 1: [batch(666, 'PROCESSED'), batch(10, 'PROCESSED')], 2: [batch(20, 'PROCESSED')] });
    const failures: string[] = [];
    const summary = await runDay(accounts, '2026-12-10', steps, { ...base, checked: new Set(), onFailure: (a, m, no) => failures.push(`${a.label}${no ? ` #${no}` : ''}: ${m}`) });
    expect(summary).toMatchObject({ checked: 2, failed: 2 });
    expect(failures).toEqual(['Blue Road #666: Could not read it', 'Down Carrier: Portal login failed']);
    expect(saved.map((r) => r.batchNo)).toEqual([10, 20]);
  });

  it('stops when asked, keeping what was done', async () => {
    const { steps, saved } = fake({ 1: [batch(10, 'PROCESSED'), batch(11, 'PROCESSED')], 2: [batch(20, 'PROCESSED')], 3: [] });
    const stopped = () => saved.length >= 1;
    await runDay(accounts, '2026-12-10', steps, { ...base, checked: new Set(), stopped });
    expect(saved).toHaveLength(1);
  });
});

describe('batches already checked', () => {
  it('are named to the portal so their invoices are not listed again, unless everything is being checked again', async () => {
    const asked: number[][] = [];
    const steps: MonitorSteps = {
      batches: async (_account, _day, skip) => {
        asked.push(skip);
        return [];
      },
      checkBatch: async () => [],
      save: async () => {},
    };
    const checked = new Set([batchKey(1, 10), batchKey(1, 11), batchKey(2, 20)]);
    await runDay(accounts.slice(0, 2), '2026-12-10', steps, { ...base, checked });
    await runDay(accounts.slice(0, 1), '2026-12-10', steps, { ...base, checked, recheck: true });
    expect(asked).toEqual([[10, 11], [20], []]);
  });

  it('a batch that was only partly read is never saved as checked', async () => {
    const saved: BatchResult[] = [];
    const steps: MonitorSteps = {
      batches: async () => [batch(10, 'PROCESSED', 3)],
      checkBatch: async () => {
        throw new Error('Stopped before every invoice was read');
      },
      save: async (r) => void saved.push(r),
    };
    const summary = await runDay(accounts.slice(0, 1), '2026-12-10', steps, { ...base, checked: new Set() });
    expect(saved).toEqual([]);
    expect(summary.failed).toBe(1);
  });
});

describe('reading flagged invoices again', () => {
  const out = (invoiceNo: string, level: InvoiceOutcome['level'], compared: boolean, message = 'x'): InvoiceOutcome => ({ invoiceNo, broker: 'Acme', level, message, compared });
  const target: BatchResult = {
    accountId: 1,
    accountLabel: 'Blue Road',
    batchNo: 10,
    transKey: 100,
    day: '2026-12-10',
    status: 'error',
    invoices: 5,
    compared: 2,
    checkAmount: 3000,
    problems: [out('1', 'error', true), out('2', 'warning', false), out('3', 'warning', true), out('4', 'warning', false)],
  };

  it('replaces only the invoices read again and judges the batch from everything left', () => {
    const fresh = [out('2', 'ok', true, ''), out('3', 'warning', true), out('4', 'ok', true, '')];
    const result = withReread(target, new Set(['2', '3', '4']), fresh);
    expect(result.problems.map((p) => p.invoiceNo)).toEqual(['1', '3']);
    // 2 compared before; invoice 3 was compared already, 2 and 4 now are as well.
    expect(result.compared).toBe(2 - 1 + 3);
    expect(result.status).toBe('error');
    expect(result.invoices).toBe(5);
  });

  it('turns a batch all right once nothing is left to look at', () => {
    const only = { ...target, status: 'warning' as const, problems: [out('2', 'warning', false)] };
    expect(withReread(only, new Set(['2']), [out('2', 'ok', true, '')])).toMatchObject({ status: 'ok', problems: [], compared: 3 });
  });

  it('can turn a warning into an error when the scan shows a different broker', () => {
    const only = { ...target, status: 'warning' as const, problems: [out('2', 'warning', false)] };
    const result = withReread(only, new Set(['2']), [out('2', 'error', true, 'Email domain: a.com is not on the RC')]);
    expect(result.status).toBe('error');
    expect(result.problems[0]).toMatchObject({ invoiceNo: '2', level: 'error' });
  });
});

describe('judgeInvoice with the broker\'s own domain beside others', () => {
  it('is fine when the verified domain is on the rate con even if a neighbour is suspect', () => {
    const check = {
      brokerKey: 'ryder',
      status: 'suspect',
      domains: [
        { domain: 'ryder.com', status: 'verified', detail: '' },
        { domain: 'ryder.cir', status: 'lookalike', detail: 'x' },
      ],
      trusted: ['ryder.com'],
      problems: ['Email domain: ryder.cir'],
      wrongBroker: [],
      load: { status: 'none' },
    } as unknown as Parameters<typeof judgeInvoice>[0]['check'];
    expect(judgeInvoice({ invoiceNo: '1', brokerName: 'RYDER', documents: 'read', check }).level).toBe('ok');
  });
});

describe('judgeInvoice with a load number of another broker', () => {
  it('is an error naming the other broker, even when the domain matches', () => {
    const check = { brokerKey: 'ryder', status: 'verified', domains: [{ domain: 'ryder.com', status: 'verified', detail: '' }], trusted: ['ryder.com'], problems: [], wrongBroker: [], load: { status: 'none' } } as unknown as Parameters<typeof judgeInvoice>[0]['check'];
    const out = judgeInvoice({ invoiceNo: '9', brokerName: 'RYDER INTEGRATED', documents: 'read', check, load: { status: 'other', number: '12345-67899', expected: ['#######'], others: ['CARDINAL'] } });
    expect(out).toMatchObject({ level: 'error', kind: 'wrong_load' });
    expect(out.message).toContain('CARDINAL');
  });
});

describe('judgeBatch with invoices marked OK', () => {
  it('ignores what a person marked fine', () => {
    const bad: InvoiceOutcome = { invoiceNo: '1', broker: 'A', level: 'error', message: 'x', compared: true };
    expect(judgeBatch([bad])).toBe('error');
    expect(judgeBatch([{ ...bad, markedOk: true }])).toBe('ok');
  });
});

describe('judgeInvoice when the billed load is on the documents', () => {
  const check = { brokerKey: 'echo', status: 'missing', domains: [], trusted: ['echo.com'], problems: [], wrongBroker: [], load: { status: 'none' } } as unknown as Parameters<typeof judgeInvoice>[0]['check'];
  const load = { status: 'other' as const, number: '929775420', expected: ['#########'], others: ['FLS'], specific: true };
  it('does not call the load another broker\'s', () => {
    expect(judgeInvoice({ invoiceNo: '1', brokerName: 'ECHO', documents: 'read', check, load: { ...load, billed: '5535124', billedOnDocs: true } }).kind).not.toBe('wrong_load');
  });
  it('says the billed load is not on the documents when it is not', () => {
    const out = judgeInvoice({ invoiceNo: '1', brokerName: 'ECHO', documents: 'read', check, load: { ...load, billed: '5535124', billedOnDocs: false } });
    expect(out.kind).toBe('wrong_load');
    expect(out.message).toContain('5535124 is not written');
  });
});

import { shuffled } from '@/lib/batchMonitor';
describe('shuffled', () => {
  it('keeps every item, leaves the original alone and follows the random numbers', () => {
    const list = [1, 2, 3, 4, 5];
    const out = shuffled(list, () => 0);
    expect([...out].sort()).toEqual(list);
    expect(list).toEqual([1, 2, 3, 4, 5]);
    expect(out).not.toEqual(list);
  });
});

describe('runDay with several clients at once', () => {
  const clients = Array.from({ length: 7 }, (_, i) => ({ id: i + 1, label: `C${i + 1}` }));
  const make = () => {
    let running = 0;
    let most = 0;
    const saved: number[] = [];
    const steps = {
      batches: async (account: { id: number }) => {
        running += 1;
        most = Math.max(most, running);
        await new Promise((r) => setTimeout(r, 5));
        running -= 1;
        return [{ trans_key: account.id, batch_no: account.id * 10, status: 'PROCESSED', check_amount: 1, invoice_count: 1, invoices: [{ invoice_key: 1, invoice_no: '1', customer: 'B', amount: 1 }] }];
      },
      checkBatch: async () => [{ invoiceNo: '1', broker: 'B', level: 'ok' as const, message: '', compared: true }],
      save: async (r: { batchNo: number }) => void saved.push(r.batchNo),
    };
    return { steps, saved, most: () => most };
  };
  const options = { checked: new Set<string>(), recheck: false, stopped: () => false };

  it('checks every client, never more at a time than asked', async () => {
    const t = make();
    const summary = await runDay(clients, '2026-12-10', t.steps, { ...options, checked: new Set(), concurrency: 3 });
    expect(summary).toMatchObject({ checked: 7, failed: 0 });
    expect(t.saved.sort((a, b) => a - b)).toEqual([10, 20, 30, 40, 50, 60, 70]);
    expect(t.most()).toBe(3);
  });
  it('is one at a time by default', async () => {
    const t = make();
    await runDay(clients, '2026-12-10', t.steps, { ...options, checked: new Set() });
    expect(t.most()).toBe(1);
  });
  it('stops taking new clients when told to', async () => {
    const t = make();
    let done = 0;
    const steps = { ...t.steps, save: async (r: { batchNo: number }) => void (done += 1, t.saved.push(r.batchNo)) };
    await runDay(clients, '2026-12-10', steps, { ...options, checked: new Set(), concurrency: 2, stopped: () => done >= 2 });
    expect(done).toBeLessThan(7);
  });
});
