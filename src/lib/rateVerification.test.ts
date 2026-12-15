import { describe, expect, it } from 'vitest';
import { defaultRvEmails, rvBodyHtml, rvBodyText, rvGroups, rvLoads, rvRouting, rvSubject } from './rateVerification';

describe('rate verification routing', () => {
  it('reads the address and the one-load-one-email rule from the FactorSoft text', () => {
    const r = rvRouting(['1602 NORTH HILLS DR - 1 load 1 email for RV', '(903) 527-0395 ***RV @ carrierpay@anlinc.com ****', 'Email:invoicing@anlinc.com']);
    expect(r).toEqual({ email: 'carrierpay@anlinc.com', onePerLoad: true, web: null });
  });

  it('finds none when the record names none', () => {
    expect(rvRouting(['Email:invoicing@anlinc.com', 'no notes'])).toEqual({ email: null, onePerLoad: false, web: null });
    expect(rvRouting(['RV: Rates@broker.com'])).toMatchObject({ email: 'rates@broker.com' });
  });

  it('does not take an address from the next line', () => {
    expect(rvRouting(['PO BOX 560687  ***RV TRIUMPH***', 'payments@armstrongtransport.com - ps']).email).toBeNull();
  });

  it('marks a broker that verifies on the web', () => {
    expect(rvRouting(['PO BOX 560687  ***RV TRIUMPH***', 'payments@armstrongtransport.com - ps']).web).toBe('Triumph');
    expect(rvRouting(['RV link on their site']).web).toBe('web');
    expect(rvRouting(['rates through RV web portal']).web).toBe('web');
    expect(rvRouting(['RV epay']).web).toBe('Epay');
  });

  it('prefers the address when the record gives one next to a web word', () => {
    expect(rvRouting(['RV @ rates@broker.com or web']).web).toBeNull();
  });

  it('is not web when RV is not mentioned', () => {
    expect(rvRouting(['Visit our web site for the load board']).web).toBeNull();
  });
});

describe('the address when none is named', () => {
  it('uses the broker address listed before the archive address', () => {
    expect(defaultRvEmails(['freightpay@circledelivers.com', 'archivetru.cadence@gmail.com'])).toEqual(['freightpay@circledelivers.com']);
    expect(defaultRvEmails(['a@x.com', 'b@x.com', 'ArchiveTru.Cadence@gmail.com', 'c@y.com'])).toEqual(['a@x.com', 'b@x.com']);
  });

  it('takes the first address when the archive one is not listed, and none when there is none', () => {
    expect(defaultRvEmails(['a@x.com', 'b@x.com'])).toEqual(['a@x.com']);
    expect(defaultRvEmails(['archivetru.cadence@gmail.com'])).toEqual([]);
    expect(defaultRvEmails([])).toEqual([]);
  });
});

describe('the letter', () => {
  const invoices = [
    { invoice_key: 1, invoice_no: '1001', customer: 'AMERICAN NATIONAL DIVERSIFIED INC', amount: 1500, po: 'L-77' },
    { invoice_key: 2, invoice_no: '1002', customer: 'Other Broker LLC', amount: 900, po: 'X' },
    { invoice_key: 3, invoice_no: '1003', customer: 'American National Diversified Inc.', amount: 2200.5, po: '' },
  ];
  const loads = rvLoads(invoices, 'AMERICAN NATIONAL DIVERSIFIED INC', 'JOHAL CARRIER INC', (k) => (k === 3 ? 'rate differs' : ''));

  it("lists only this broker's loads", () => {
    expect(loads.map((l) => l.invoiceNo)).toEqual(['1001', '1003']);
  });

  it('is one email for all loads, or one per load when the broker asks', () => {
    expect(rvGroups({ email: 'a@b.com', onePerLoad: false, web: null }, loads)).toHaveLength(1);
    expect(rvGroups({ email: 'a@b.com', onePerLoad: true, web: null }, loads)).toHaveLength(2);
    expect(rvGroups({ email: 'a@b.com', onePerLoad: true, web: null }, [])).toEqual([]);
  });

  it('has the template with every load in the table', () => {
    const html = rvBodyHtml(loads);
    expect(html).toContain('verify the rates on the following load(s)');
    expect(html).toContain('<u>Inv#</u>');
    expect(html).toContain('$1,500.00');
    expect(html).toContain('rate differs');
    expect(html).toContain('advances, fees, or issues');
    expect(rvBodyText(loads)).toContain('Inv# 1003');
    expect(rvSubject([loads[0]])).toBe('Load# L-77');
    expect(rvSubject([loads[1]])).toBe('Inv# 1003');
    expect(rvSubject(loads)).toBe('Rate verification - 2 loads');
  });
});
