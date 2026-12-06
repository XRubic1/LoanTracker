import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { DailySummaryData, DayRow } from '@/lib/clientDailyApi';
import { DailySummaryPage, DailySummaryView } from './DailySummaryPage';

vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ isPlatformAdmin: false }) }));

const day = (over: Partial<DayRow> = {}): DayRow => ({
  account_id: 1,
  day: '2026-12-07',
  account_label: 'Acme Trucking',
  status: 'ok',
  error: null,
  open_invoices: 12,
  open_amount: 20000,
  n_0_30: 5,
  amt_0_30: 8000,
  n_31_60: 4,
  amt_31_60: 6000,
  n_61_79: 2,
  amt_61_79: 4000,
  n_80_plus: 1,
  amt_80_plus: 2000,
  findings_open: 2,
  findings_high: 2,
  claims_amount: 450,
  risk_amount: 2000,
  exposure: 2450,
  reserve: 1000,
  projected_reserve: -1450,
  negative_risk: true,
  notes_read: 9,
  ai_read: 4,
  ai_model: 'claude-haiku-5-5',
  ai_input: 12000,
  ai_output: 900,
  ai_calls: 6,
  ai_cost: 0.0213,
  ai_summary: { ai: true, bullets: [{ text: 'Call 3 carriers about the claim', kind: 'claim' }] },
  ran_at: '2026-12-07T10:00:00Z',
  ...over,
});

const fixture: DailySummaryData = {
  clients: [{ account_id: 1, account_label: 'Acme Trucking', last_day: '2026-12-07', last_status: 'ok', last_error: null, flags: [{ code: 'paperwork_issues', text: 'Paperwork problems on 3 invoices, they ran 71 days on average', count: 3, amount: 0, since: '2026-10-01', last: '2026-12-01' }] }],
  latest: [day()],
  previous: [day({ day: '2026-12-06', amt_80_plus: 1000 })],
  history: [day(), day({ day: '2026-12-06', amt_80_plus: 1000 })],
  aiToday: { calls: 6, input: 12000, output: 900, cost: 0.0213, unpriced: 0 },
  aiMonth: { calls: 40, input: 90000, output: 7000, cost: 0.31, unpriced: 0 },
  findings: [
    { account_id: 1, invoice_key: 1, invoice_no: 'A100', broker: 'Adams Express', kind: 'claim', severity: 'high', est_amount: 450, amount_basis: 'notes', balance: 1000, days: 40, text: 'Shortage claim', quote: 'deducted $450.00 for shortage', first_seen: '2026-12-01', last_seen: '2026-12-07' },
    { account_id: 1, invoice_key: 2, invoice_no: 'A101', broker: 'Zed', kind: 'no_payment', severity: 'high', est_amount: 2000, amount_basis: 'balance', balance: 2000, days: 82, text: '82 days, past 80, no payment info', quote: '', first_seen: '2026-11-20', last_seen: '2026-12-07' },
  ],
  brokers: [],
};

describe('DailySummaryPage', () => {
  it('renders the heading and the run button before anything is loaded', () => {
    const html = renderToStaticMarkup(<DailySummaryPage />);
    expect(html).toContain('Daily summary');
    expect(html).toContain('Run now');
  });

  it('shows a card per client with status, icon counts and the claim amount', () => {
    const html = renderToStaticMarkup(<DailySummaryView data={fixture} />);
    expect(html).toContain('Acme Trucking');
    expect(html).toContain('title="Claim"');
    expect(html).toContain('title="No payment info"');
    expect(html).toContain('At risk');
    expect(html).toContain('AI cost today');
    expect(html).toContain('$0.0213');
    expect(html).toContain('month $0.31');
  });

  it('opens a client with the AI lines, aging, AI used (small) and the notes', () => {
    const html = renderToStaticMarkup(<DailySummaryView data={fixture} opened={1} />);
    expect(html).toContain('Call 3 carriers about the claim');
    expect(html).toContain('Paperwork issues');
    expect(html).toContain('claude-haiku-5-5');
    expect(html).toContain('deducted $450.00 for shortage');
    expect(html).toContain('Paperwork problems on 3 invoices');
  });

  it('says so when nothing has been run yet', () => {
    expect(renderToStaticMarkup(<DailySummaryView data={{ ...fixture, latest: [], findings: [] }} />)).toContain('Nothing yet');
  });
});
