import type { FactorsoftBroker } from '@/lib/brokerFactorsoft';
import { rvRouting } from '@/lib/rateVerification';

/** Whether a broker works on a website, as the team marked it. No login is needed for this: it only tells people to look there. */

/** The services the dropdown offers; "Other" takes any name. */
export const WEB_SERVICES = ['Triumph', 'ePay'];

/** Stored: nothing means "go by the FactorSoft notes", "none" means not on the web, "web" is a website without a named service. */
export const NOT_ON_WEB = 'none';
export const PLAIN_WEB = 'web';

/** What a broker's status is: the team's choice, else what the FactorSoft notes say (a service name, "web", or null). */
export function effectiveWeb(stored: string | undefined, fromNotes: string | null): string | null {
  if (stored === NOT_ON_WEB) return null;
  if (stored) return stored;
  return fromNotes;
}

/** What the FactorSoft notes say: a service name, "web", or null. */
export const autoWeb = (r: FactorsoftBroker | undefined): string | null => (r ? rvRouting([r.address, ...r.phones, r.notes, r.warning, r.credit?.note ?? '']).web : null);

/** The tag shown: "WEB" or "WEB-Triumph". */
export const webTag = (service: string): string => (service.toLowerCase() === PLAIN_WEB ? 'WEB' : `WEB-${service}`);

/** The dropdown's value for a stored status, and back. */
export function dropdownOf(stored: string | undefined): { choice: string; other: string } {
  if (!stored) return { choice: '', other: '' };
  if (stored === NOT_ON_WEB || stored === PLAIN_WEB) return { choice: stored, other: '' };
  const known = WEB_SERVICES.find((s) => s.toLowerCase() === stored.toLowerCase());
  return known ? { choice: known, other: '' } : { choice: 'other', other: stored };
}

/** The value to store for the dropdown, or an error to show. */
export function storedOf(choice: string, other: string): { value: string | null } | { error: string } {
  if (choice === '') return { value: null };
  if (choice === 'other') {
    const name = other.trim().slice(0, 40);
    return name ? { value: name } : { error: 'Type the name of the website service.' };
  }
  return { value: choice };
}
