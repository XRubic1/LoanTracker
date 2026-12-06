import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DailySummaryPage } from './DailySummaryPage';

describe('DailySummaryPage', () => {
  it('renders the heading and the run button before anything is loaded', () => {
    const html = renderToStaticMarkup(<DailySummaryPage />);
    expect(html).toContain('Daily summary');
    expect(html).toContain('Run now');
  });
});
