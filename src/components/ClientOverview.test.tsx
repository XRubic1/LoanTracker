import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { LastMonthCell, REVIEW_MESSAGE } from './ClientOverview';
import type { MonthCompare } from '@/lib/clientAnalysis';

const compare = (overrides: Partial<MonthCompare>): MonthCompare => ({
  month: '2026-11-01',
  basedOn: 3,
  balance: { last: 350000, baseline: 400000, percent: -12.5 },
  sales: { last: 240000, baseline: 300000, percent: -20 },
  verdict: 'falling',
  partial: false,
  ...overrides,
});

describe('LastMonthCell', () => {
  it('shows the verdict and how A/R and sales moved', () => {
    const html = renderToStaticMarkup(<LastMonthCell compare={compare({})} />);
    expect(html).toContain('Falling');
    expect(html).toContain('▼ 13%');
    expect(html).toContain('▼ 20%');
  });

  it('shows growth with an up arrow', () => {
    const html = renderToStaticMarkup(
      <LastMonthCell
        compare={compare({ verdict: 'growing', balance: { last: 440000, baseline: 400000, percent: 10 }, sales: null })}
      />
    );
    expect(html).toContain('Growing');
    expect(html).toContain('▲ 10%');
  });

  it('marks a partly covered month and shows a dash when there is nothing to compare', () => {
    expect(renderToStaticMarkup(<LastMonthCell compare={compare({ partial: true })} />)).toContain('Falling ~');
    expect(renderToStaticMarkup(<LastMonthCell compare={null} />)).toContain('—');
  });

  it('uses the wording the review warning should carry', () => {
    expect(REVIEW_MESSAGE).toBe('Significant decrease in A/R — manual review required.');
  });
});
