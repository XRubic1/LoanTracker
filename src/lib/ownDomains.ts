/**
 * The email domains a client (the carrier) writes from. They are on its own rate confirmations as the carrier's contact
 * (dispatch@adams-express.com) and say nothing about the broker, so they are left out when reading a rate con.
 */
import { isFreeMail, registrableDomain } from '@/lib/brokerDomains';

/** The company domains in a client's contact emails (semicolon or comma separated). Free mail is left out. */
export function domainsOfEmails(text: string | null | undefined): string[] {
  const out = new Set<string>();
  for (const part of (text ?? '').split(/[;,\s]+/)) {
    const at = part.lastIndexOf('@');
    if (at < 0) continue;
    const host = part.slice(at + 1).trim().toLowerCase().replace(/[>)\].]+$/, '');
    if (!/^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/.test(host)) continue;
    const domain = registrableDomain(host);
    if (domain && !isFreeMail(domain)) out.add(domain);
  }
  return [...out];
}
