import { describe, expect, it } from 'vitest';
import { summarizeBroker } from './brokerMotus';
import type { MotusInsurancePolicy, MotusInsuranceReport } from './motusInsurance';

const policy = (over: Partial<MotusInsurancePolicy>): MotusInsurancePolicy => ({ companyName: 'SURETY CO', policyNumber: 'P1', form: 'BMC-84', insuranceFiled: '$75,000', status: 'Active', receivedDate: null, effectiveDate: '1/1/2026', cancellationDate: null, active: true, activeWithCancellation: false, hasCancellationDate: false, ...over });
const report = (policies: MotusInsurancePolicy[], statusActive = true): MotusInsuranceReport => ({
  dotNumber: '1', legalName: 'ACME BROKERS', accountUrl: '', queriedAt: '', insuranceActive: true,
  authorities: [{ id: 'a', legalName: 'ACME', authorityType: 'Broker', docketNumber: 'MC1', status: statusActive ? 'Active' : 'Revoked', statusReason: null, statusActive, minimumInsurance: null, detailUrl: '', policies, insuranceActive: true }],
});

describe('summarizeBroker', () => {
  it('keeps the DOT number and the MOTUS account link', () => {
    const s = summarizeBroker({ ...report([]), dotNumber: '2223295', accountUrl: 'https://motus.dot.gov/customer/2223295/account' });
    expect(s.dotNumber).toBe('2223295');
    expect(s.accountUrl).toContain('/customer/2223295/');
  });
  it('is clean with an active bond and insurance', () => {
    const s = summarizeBroker(report([policy({}), policy({ form: 'BMC-91X', companyName: 'INS CO' })]));
    expect(s.flags).toEqual([]);
    expect(s.bond?.companyName).toBe('SURETY CO');
    expect(s.insurance?.companyName).toBe('INS CO');
  });
  it('flags a missing bond and insurance', () => expect(summarizeBroker(report([])).flags).toEqual(['No bond on file.', 'No insurance on file.']));
  it('flags a cancelled bond and an inactive authority', () => {
    const s = summarizeBroker(report([policy({ status: 'Canceled', active: false, cancellationDate: '9/1/2026', hasCancellationDate: true })], false));
    expect(s.flags[0]).toMatch(/Authority is Revoked/);
    expect(s.flags).toContain('Bond is cancelled (9/1/2026).');
  });
});
