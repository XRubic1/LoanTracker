import { describe, expect, it } from 'vitest';
import {
  brokerRowFrom,
  creditOf,
  emailList,
  isRecordFresh,
  mergeEmails,
  readDebtorRecord,
  sameBrokerName,
  RECORD_FRESH_MS,
  storedFrom,
  stripLogins,
  withStored,
} from '../../supabase/functions/_shared/debtorRecord';

// The shape FactorSoft's getdebtorinfo answers with (C.H. Robinson, trimmed).
const ROW = {
  DebtorKey: 241,
  Addr1: 'PO BOX 5550 TL Resolution@chrobinson.com',
  Addr2: '*******RV WEB********',
  City: 'CORAVILLE',
  State: 'IA',
  ZipCode: '52241',
  Email: 'loaddocs@chrobinson.com; archivetru.cadence@gmail.com',
  TotalCreditLimit: 8500000,
  AgeNoBuyDesc: 'NO BUY',
  Warning: '',
  Notes: 'Important Broker Rules\nWeb Portal\nURL: https://portal.example.com\nUsername: someone@example.com\nPassword: not-a-real-one\nGroup Support: 800-326-9977',
  Amt0: 59639.22,
  Amt1: 56290,
  Amt2: 59375,
  Amt3: 0,
  Amt4: 3000,
  Amt5: 0,
};

describe('readDebtorRecord', () => {
  it('reads every email, the limit, the no-buy flag and this client\'s aging', () => {
    const r = readDebtorRecord([ROW])!;
    expect(r.debtorKey).toBe(241);
    expect(r.emails).toEqual(['loaddocs@chrobinson.com', 'archivetru.cadence@gmail.com']);
    expect(r.creditLimit).toBe(8_500_000);
    expect(r.clientNoBuy).toBe('NO BUY');
    expect(r.clientAging).toEqual([59639.22, 56290, 59375, 0, 3000]);
  });

  it('keeps city, state and zip and drops the FactorSoft marker line', () => {
    const r = readDebtorRecord([ROW])!;
    expect(r.addr1).toBe('PO BOX 5550 TL Resolution@chrobinson.com');
    expect(r.addr2).toBe('CORAVILLE, IA, 52241');
  });

  it('never carries a login from the notes', () => {
    const r = readDebtorRecord([ROW])!;
    expect(r.notes).toContain('Group Support: 800-326-9977');
    expect(r.notes).not.toMatch(/password|username|not-a-real-one|someone@example/i);
  });

  it('answers null when FactorSoft has no such broker', () => {
    expect(readDebtorRecord([])).toBeNull();
    expect(readDebtorRecord(null)).toBeNull();
  });
});

describe('emails', () => {
  it('splits on commas, semicolons and spaces, lower cases and removes repeats', () => {
    expect(emailList('A@x.com, a@x.com; b@y.org  junk')).toEqual(['a@x.com', 'b@y.org']);
    expect(emailList(['a@x.com', 'B@y.org'])).toEqual(['a@x.com', 'b@y.org']);
    expect(emailList(null)).toEqual([]);
  });

  it('merges the search row with the full record without repeats', () => {
    expect(mergeEmails('loaddocs@chrobinson.com', ['loaddocs@chrobinson.com', 'archivetru.cadence@gmail.com'])).toEqual([
      'loaddocs@chrobinson.com',
      'archivetru.cadence@gmail.com',
    ]);
  });
});

describe('stripLogins', () => {
  it('drops lines with a username, password, login or PIN and keeps the rest', () => {
    expect(stripLogins('Call 800\nLogin: a\nPIN 1234\nEmail ap@x.com')).toBe('Call 800\nEmail ap@x.com');
  });
});

describe('a record read once per run', () => {
  const now = Date.parse('2026-12-15T12:00:00Z');
  const stored = storedFrom(readDebtorRecord([ROW])!, new Date(now - 60_000).toISOString());

  it('is reused by the next carrier of the run, and not after the run', () => {
    expect(isRecordFresh(stored, now)).toBe(true);
    expect(isRecordFresh({ fetchedAt: new Date(now - RECORD_FRESH_MS - 1).toISOString() }, now)).toBe(false);
    expect(isRecordFresh(null, now)).toBe(false);
    expect(isRecordFresh({ fetchedAt: 'not a date' }, now)).toBe(false);
  });

  it('completes the search row with every email and the limit, but nothing that belongs to one client', () => {
    const broker = withStored({ email: 'loaddocs@chrobinson.com', name: 'C.H. ROBINSON' }, stored);
    expect(broker.emails).toEqual(['loaddocs@chrobinson.com', 'archivetru.cadence@gmail.com']);
    expect(broker.creditLimit).toBe(8_500_000);
    expect('noBuy' in broker).toBe(false);
    expect('clientNoBuy' in broker).toBe(false);
    expect('clientAging' in broker).toBe(false);
  });
});

describe('brokerRowFrom', () => {
  const search = {
    DebtorKey: '241',
    MC: '131029',
    DotNumber: '02211804',
    company: 'C.H. ROBINSON',
    addr1: 'PO BOX 5550 TL Resolution@chrobinson.com',
    city: 'CORAVILLE',
    st: 'IA',
    phone1: '8003269977',
    phone2: '8003721284',
    email: 'loaddocs@chrobinson.com',
    CredRate: 'B',
    CreditScore: '91',
    Paydex: '37',
    NoBuyDesc: '',
    CalcDaysToPay1: '37',
    CalcDaysToPay2: '43',
    CalcDaysToPay3: '43',
    CalcInvCount1: '71607',
    RateDate: '12/15/2026 1:00:02 AM',
  };

  it('keeps identity, every email, the limit and the credit figures', () => {
    const row = brokerRowFrom(search, readDebtorRecord([ROW]), '2026-12-15T12:00:00Z');
    expect(row).toMatchObject({
      debtor_key: 241,
      broker_name: 'C.H. ROBINSON',
      mc: '131029',
      dot: '2211804',
      city: 'CORAVILLE',
      state: 'IA',
      phones: ['8003269977', '8003721284'],
      emails: ['loaddocs@chrobinson.com', 'archivetru.cadence@gmail.com'],
      credit_limit: 8_500_000,
      fetched_at: '2026-12-15T12:00:00Z',
    });
    expect(row.credit).toMatchObject({ rating: 'B', score: 91, paydex: 37, daysToPay: [37, 43, 43], noBuy: '' });
  });

  it('never keeps one client\'s no-buy flag or aging', () => {
    const row = JSON.stringify(brokerRowFrom(search, readDebtorRecord([ROW])));
    expect(row).not.toMatch(/NO BUY|clientAging|59639/);
  });

  it('leaves the full record\'s parts out when it could not be read, so an earlier read is not blanked', () => {
    const row = brokerRowFrom(search, null);
    expect(row).not.toHaveProperty('credit_limit');
    expect(row).not.toHaveProperty('notes');
    expect(row).not.toHaveProperty('fetched_at');
    expect(row.emails).toEqual(['loaddocs@chrobinson.com']);
  });

  it('reads blank credit figures as missing, not as zero', () => {
    expect(creditOf({ CreditScore: '', Paydex: undefined }).score).toBeNull();
    expect(creditOf({ Paydex: undefined }).paydex).toBeNull();
  });
});

describe('sameBrokerName', () => {
  it('ignores case, punctuation and spacing', () => {
    expect(sameBrokerName('C.H. ROBINSON', 'c h robinson')).toBe(true);
    expect(sameBrokerName('Acme  Logistics,', 'ACME LOGISTICS')).toBe(true);
  });

  it('keeps INC and LLC apart: they are other companies', () => {
    expect(sameBrokerName('Trinity Logistics', 'Trinity Logistics INC')).toBe(false);
    expect(sameBrokerName('', '')).toBe(false);
  });
});
