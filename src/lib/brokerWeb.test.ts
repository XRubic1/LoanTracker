import { describe, expect, it } from 'vitest';
import { judgeWeb, loadPageUrl, mayClick, sameSite, siteOf, validLoadUrl, validLoginUrl, type WebLookup } from '@/lib/brokerWeb';

const lookup = (over: Partial<WebLookup> & { result?: Partial<NonNullable<WebLookup['result']>> | null }): WebLookup => ({
  id: 1, brokerKey: 'TRAFFIX', loadNumber: 'L1', invoiceNo: '1', billed: 1000, status: 'done', screenshot: null, createdAt: '', steps: [], startedAt: null,
  ...over,
  result: over.result === null ? null : { outcome: 'found', rate: 1000, rateText: '$1,000', loadStatus: 'Delivered', issues: [], notes: '', ...over.result },
});

describe('judgeWeb', () => {
  it('says nothing without a lookup', () => expect(judgeWeb(undefined, 1000)).toBeNull());
  it('waits while queued or running', () => {
    expect(judgeWeb(lookup({ status: 'queued' }), 1000)?.tone).toBe('wait');
    expect(judgeWeb(lookup({ status: 'running' }), 1000)?.tone).toBe('wait');
  });
  it('says what the worker is doing', () => expect(judgeWeb(lookup({ status: 'running', steps: [{ at: '', text: 'Logged in' }, { at: '', text: 'Opened the load page' }] }), 1000)?.text).toBe('Opened the load page'));
  it('matches when the rate is the same', () => expect(judgeWeb(lookup({}), 1000)).toEqual({ tone: 'ok', text: 'Website rate $1,000.00 matches · Delivered' }));
  it('flags a different rate', () => expect(judgeWeb(lookup({ result: { rate: 900 } }), 1000)?.tone).toBe('bad'));
  it('warns on issues even when the rate matches', () => expect(judgeWeb(lookup({ result: { issues: ['Deduction of $50'] } }), 1000)?.tone).toBe('warn'));
  it('warns when the load was not found or a person is needed', () => {
    expect(judgeWeb(lookup({ result: { outcome: 'not_found', rate: null, notes: 'No such load' } }), 1000)?.text).toBe('No such load');
    expect(judgeWeb(lookup({ result: { outcome: 'needs_person', rate: null } }), 1000)?.tone).toBe('warn');
  });
  it('warns when the lookup failed', () => expect(judgeWeb(lookup({ status: 'failed', result: null }), 1000)?.tone).toBe('warn'));
});

describe('login address and site', () => {
  it('takes https addresses only', () => {
    expect(validLoginUrl('https://app.traffix.com/')).toBe('https://app.traffix.com/');
    expect(validLoginUrl('http://app.traffix.com')).toBeNull();
    expect(validLoginUrl('https://user:pw@app.traffix.com')).toBeNull();
    expect(validLoginUrl('nonsense')).toBeNull();
  });
  it('keeps to the same site', () => {
    expect(siteOf('app.traffix.com')).toBe('traffix.com');
    expect(siteOf('portal.example.co.uk')).toBe('example.co.uk');
    expect(sameSite('https://login.traffix.com/x', 'https://app.traffix.com/')).toBe(true);
    expect(sameSite('https://evil.com/', 'https://app.traffix.com/')).toBe(false);
    expect(sameSite('https://traffix.com.evil.com/', 'https://app.traffix.com/')).toBe(false);
  });
});

describe('load page address', () => {
  const login = 'https://app.traffix.com/';
  it('takes a template on the same site with {load}', () => {
    expect(validLoadUrl('https://app.traffix.com/CPA/shipmentDetails/{load}', login)).toBe('https://app.traffix.com/CPA/shipmentDetails/{load}');
    expect(validLoadUrl('', login)).toBeNull();
  });
  it('refuses other sites, a missing {load} and non-https', () => {
    expect(validLoadUrl('https://evil.com/{load}', login)).toBeUndefined();
    expect(validLoadUrl('https://app.traffix.com/CPA/shipmentDetails/', login)).toBeUndefined();
    expect(validLoadUrl('http://app.traffix.com/{load}', login)).toBeUndefined();
  });
  it('puts the load number in', () => expect(loadPageUrl('https://app.traffix.com/CPA/shipmentDetails/{load}', ' T01784744 ')).toBe('https://app.traffix.com/CPA/shipmentDetails/T01784744'));
});

describe('mayClick', () => {
  it('allows login and search', () => {
    expect(mayClick('Sign in')).toBe(true);
    expect(mayClick('Search')).toBe(true);
    expect(mayClick('Load 12345')).toBe(true);
  });
  it('refuses anything that pays, accepts or changes', () => {
    for (const t of ['Quick Pay', 'Accept load', 'Submit', 'Delete', 'Dispute', 'Sign out', 'Pay now']) expect(mayClick(t)).toBe(false);
  });
});
