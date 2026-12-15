import { describe, expect, it } from 'vitest';
import { brokerKey } from '@/lib/brokerSplit';
import { brokersToPull, domainsOfEmail, emailsOfPortal, isPulled, portalEmails, pullSystemDomains, withFactorsoft, type SystemDomains } from '@/lib/systemDomains';
import { checkBroker } from '@/lib/brokerKnowledge';
import type { PortalBatchInvoiceRow } from '@/lib/portalUpload';

const inv = (key: number, customer: string): PortalBatchInvoiceRow => ({ invoice_key: key, invoice_no: `I${key}`, customer, amount: 100 });
const row = (name: string, domains: string[], checkedAt = new Date().toISOString()): SystemDomains => ({ brokerKey: brokerKey(name), brokerName: name, domains, checkedAt });

describe('domains from the portal email field', () => {
  it('takes the business domains of every address and leaves free mail out', () => {
    expect(domainsOfEmail('billing@shiptrinity.net; ops@mail.shiptrinity.net, someone@gmail.com')).toEqual(['shiptrinity.net']);
    expect(domainsOfEmail('')).toEqual([]);
  });

  it('lists the addresses as the portal holds them', () => {
    expect(emailsOfPortal('Billing@ShipTrinity.net; ops@shiptrinity.net, billing@shiptrinity.net notes')).toEqual(['billing@shiptrinity.net', 'ops@shiptrinity.net']);
    expect(emailsOfPortal('')).toEqual([]);
  });
});

describe('the full FactorSoft record', () => {
  it('lists every address the record holds with the search row\'s', () => {
    expect(portalEmails({ email: 'loaddocs@chrobinson.com', emails: ['archive@cadence.com', 'LOADDOCS@chrobinson.com'] })).toEqual(['archive@cadence.com', 'loaddocs@chrobinson.com']);
    expect(portalEmails({ email: 'a@x.com' })).toEqual(['a@x.com']);
  });

  it('adds the shared FactorSoft emails to the portal\'s, and makes a broker only FactorSoft knows known', () => {
    const portal = row('C.H. ROBINSON', ['chrobinson.com']);
    const merged = withFactorsoft(
      { [portal.brokerKey]: { ...portal, emails: ['loaddocs@chrobinson.com'] } },
      [
        { key: portal.brokerKey, name: 'C.H. ROBINSON', emails: ['loaddocs@chrobinson.com', 'ap@robinson-extra.com'], fetchedAt: '2026-12-15T10:00:00Z' },
        { key: brokerKey('Acme Freight'), name: 'Acme Freight', emails: ['bill@acmefreight.com', 'x@gmail.com'], fetchedAt: '2026-12-15T10:00:00Z' },
        { key: brokerKey('No Mail LLC'), name: 'No Mail LLC', emails: [], fetchedAt: null },
      ]
    );
    expect(merged[portal.brokerKey].domains).toEqual(['chrobinson.com', 'robinson-extra.com']);
    expect(merged[brokerKey('Acme Freight')].domains).toEqual(['acmefreight.com']);
    expect(merged[brokerKey('Acme Freight')].emails).toEqual(['bill@acmefreight.com', 'x@gmail.com']);
    expect(merged[brokerKey('No Mail LLC')]).toBeUndefined();
    expect(isPulled(merged[brokerKey('Acme Freight')])).toBe(true);
  });
});

describe('what is pulled', () => {
  it('asks once per broker, and not about brokers already pulled', () => {
    const worldwide = row('WORLDWIDE LOGISTICS, INC. / IL', ['wwlogistics.com']);
    const known = { [worldwide.brokerKey]: worldwide };
    const todo = brokersToPull([inv(1, 'WORLDWIDE LOGISTICS, INC. / IL'), inv(2, 'Acme LLC'), inv(3, 'Acme'), inv(4, 'Zed Freight')], known);
    expect(todo.map((r) => r.invoice_key)).toEqual([2, 4]);
  });

  it('asks again about a broker with no address only after a week', () => {
    const now = Date.now();
    expect(isPulled(row('A', []), now)).toBe(true);
    expect(isPulled(row('A', [], new Date(now - 8 * 86_400_000).toISOString()), now)).toBe(false);
    expect(isPulled(undefined, now)).toBe(false);
  });

  it('saves what the portal holds, and nothing for a lookup that failed', async () => {
    const saved: SystemDomains[] = [];
    const asked = await pullSystemDomains([inv(1, 'Trinity Logistics'), inv(2, 'Broken Co'), inv(3, 'No Match Inc')], {}, {
      lookup: async (r) => {
        if (r.customer === 'Broken Co') throw new Error('login failed');
        if (r.customer === 'No Match Inc') return null;
        return { debtorKey: 1, name: r.customer, mc: '', city: '', state: '', email: 'a@shiptrinity.net' };
      },
      save: async (rows) => void saved.push(...rows),
    });
    expect(asked).toBe(3);
    expect(saved.map((s) => [s.brokerName, s.domains])).toEqual([
      ['Trinity Logistics', ['shiptrinity.net']],
      ['No Match Inc', []],
    ]);
  });
});

describe('the rate con against the portal’s domain', () => {
  const page = (file: string, text: string) => ({ file, page: 1, lines: text.split('\n'), segments: [] });
  const check = (text: string, system?: string[]) =>
    checkBroker({
      pages: [
        page('0.pdf', 'Invoice #1\nBill To: Trinity Logistics\nTotal $1,000.00'),
        page('a.pdf', `Trinity Logistics\nRate Confirmation\nCarrier: Blue Road Transport LLC\nLoad #: 5566778\n${text}`),
      ] as never,
      brokerName: 'Trinity Logistics',
      carrierName: 'Some Carrier',
      portalLoad: '',
      rateConLoad: null,
      facts: [],
      rules: {},
      system,
    });

  it('is verified when the rate con shows the portal’s domain', () => {
    const result = check('Rate confirmation\nDispatch: ops@shiptrinity.net', ['shiptrinity.net']);
    expect(result.status).toBe('verified');
    expect(result.problems).toEqual([]);
  });

  it('warns to check the broker when it shows another domain', () => {
    const result = check('Rate confirmation\nDispatch: ops@trinitylogistics.com', ['shiptrinity.net']);
    expect(result.problems.join(' ')).toMatch(/right broker.*shiptrinity\.net.*trinitylogistics\.com/);
    expect(result.status).toBe('missing');
  });

  it('says nothing more than before when the portal holds no domain', () => {
    expect(check('Rate confirmation\nDispatch: ops@trinitylogistics.com').problems).toEqual([]);
  });
});
