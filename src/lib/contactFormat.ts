/** How broker contacts are shown. */
import { ARCHIVE_EMAIL } from '@/lib/emailDraft';

/**
 * The broker's own addresses: our internal archive address is never shown as one. Only for what is shown or counted:
 * the stored list keeps it, because rate verification uses its position, and paperwork still sends it a copy.
 */
export const brokerAddresses = (emails: string[]): string[] => emails.filter((e) => e.trim().toLowerCase() !== ARCHIVE_EMAIL);

/** One text holding addresses split by ";" or ",", without the archive address. */
export const brokerAddressText = (text: string): string => brokerAddresses(text.split(/[;,]/).map((e) => e.trim()).filter(Boolean)).join('; ');

/** "3172813011" or "1-317-281-3011" as "(317) 281-3011". Anything else (extensions, foreign numbers) is left as written. */
export function formatPhone(phone: string): string {
  if (!/^[\d\s().+-]+$/.test(phone)) return phone.trim();
  const digits = phone.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
  return digits.length === 10 ? `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}` : phone.trim();
}
