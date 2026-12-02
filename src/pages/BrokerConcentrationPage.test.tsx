import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BrokerConcentrationPage } from './BrokerConcentrationPage';

describe('BrokerConcentrationPage', () => {
  it('renders the heading, the 20% rule and the refresh button', () => {
    const html = renderToStaticMarkup(<BrokerConcentrationPage />);
    expect(html).toContain('Broker Concentration');
    expect(html).toContain('more than 20% of its A/R');
    expect(html).toContain('Refresh balances');
  });
});
