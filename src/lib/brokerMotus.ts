/**
 * What FMCSA MOTUS says about a broker's MC: is the authority active, is the surety bond (BMC-84 / BMC-85) active and who
 * is it filed with, and is there active insurance on file. Pure: it reads a MotusInsuranceReport.
 */
import { currentMotusPolicies, type MotusAuthority, type MotusInsurancePolicy, type MotusInsuranceReport } from '@/lib/motusInsurance';

export interface BrokerMotus {
  legalName: string;
  dotNumber: string;
  /** The broker's account page on MOTUS. */
  accountUrl: string;
  authority: { type: string; status: string; active: boolean; reason: string | null } | null;
  /** The bond filings (BMC-84 / BMC-85): the active one when there is one, else the newest. */
  bond: MotusInsurancePolicy | null;
  /** Insurance filings (BMC-91 / 91X and any other that is not a bond). */
  insurance: MotusInsurancePolicy | null;
  /** Plain problems, worst first; empty when the authority, bond and insurance are all active. */
  flags: string[];
}

export const isBond = (p: MotusInsurancePolicy) => /\b(84|85)\b|BMC-?8[45]/i.test(p.form);

/** A broker's own authority first; a carrier-only MC falls back to whatever authorities there are. */
function brokerAuthority(authorities: MotusAuthority[]): MotusAuthority | null {
  return authorities.find((a) => /broker/i.test(a.authorityType)) ?? authorities[0] ?? null;
}

export function summarizeBroker(report: MotusInsuranceReport): BrokerMotus {
  const authority = brokerAuthority(report.authorities);
  const policies = authority ? currentMotusPolicies(authority.policies) : [];
  const bonds = authority ? authority.policies.filter(isBond) : [];
  const bond = currentMotusPolicies(bonds)[0] ?? null;
  const insurance = policies.find((p) => !isBond(p)) ?? null;
  const flags: string[] = [];
  if (!authority) flags.push('No operating authority found for this MC.');
  else if (!authority.statusActive) flags.push(`Authority is ${authority.status || 'not active'}${authority.statusReason ? `: ${authority.statusReason}` : ''}.`);
  if (authority && !bond) flags.push('No bond on file.');
  else if (bond && !bond.active) flags.push(bond.hasCancellationDate ? `Bond is cancelled (${bond.cancellationDate}).` : `Bond is ${bond.status}.`);
  if (authority && !insurance) flags.push('No insurance on file.');
  else if (insurance && !insurance.active) flags.push(insurance.hasCancellationDate ? `Insurance is cancelled (${insurance.cancellationDate}).` : `Insurance is ${insurance.status}.`);
  return {
    legalName: report.legalName,
    dotNumber: report.dotNumber,
    accountUrl: report.accountUrl,
    authority: authority ? { type: authority.authorityType, status: authority.status, active: authority.statusActive, reason: authority.statusReason } : null,
    bond,
    insurance,
    flags,
  };
}
