/**
 * The web and email domains on a rate confirmation, and whether one is a misspelling or imitation of a
 * domain already known. Fixed, inspectable rules.
 */
import type { PdfPage } from '@/lib/rateCon';

export interface FoundDomain {
  /** The part that has to be registered, such as "acme.com" for "mail.acme.com". */
  domain: string;
  /** Every full address it was written as. */
  hosts: string[];
}

/** Endings made of two parts, and hosting services where anyone can take a name in front. */
const TWO_PART_ENDINGS = new Set(
  [
    'co.uk org.uk com.mx com.au net.au com.br co.nz com.co co.za co.in com.cn com.ar com.tr on.ca qc.ca bc.ca ab.ca',
    'onmicrosoft.com wixsite.com godaddysites.com weebly.com wordpress.com blogspot.com github.io web.app netlify.app',
    'vercel.app azurewebsites.net square.site',
  ]
    .join(' ')
    .split(' ')
);

const FREE_MAIL = new Set(
  [
    'gmail.com googlemail.com yahoo.com ymail.com rocketmail.com outlook.com hotmail.com live.com msn.com aol.com',
    'icloud.com me.com mac.com protonmail.com proton.me pm.me comcast.net att.net verizon.net sbcglobal.net bellsouth.net',
    'mail.com email.com gmx.com gmx.net zoho.com zohomail.com yandex.com mail.ru qq.com 163.com',
    'yahoo.ca yahoo.co.uk hotmail.ca hotmail.co.uk outlook.es yahoo.com.mx hotmail.es live.com.mx',
  ]
    .join(' ')
    .split(' ')
);

export const isFreeMail = (domain: string) => FREE_MAIL.has(domain);

export function registrableDomain(host: string): string {
  const labels = host.split('.');
  const take = TWO_PART_ENDINGS.has(labels.slice(-2).join('.')) ? 3 : 2;
  return labels.slice(-take).join('.');
}

/** A domain someone typed or one read from text, tidied. Null when it is not a domain. */
export function cleanHost(raw: string): string | null {
  const host = raw
    .normalize('NFKC')
    .trim()
    // Text that ran into the ending, as in "acme.comPhone".
    .replace(/(\.(?:com|net|org))(?=\p{Lu}\p{Ll}).*$/u, '$1')
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, '')
    .replace(/[/?#].*$/, '')
    .replace(/^.*@/, '')
    .replace(/^[.-]+|[.-]+$/g, '')
    .replace(/^www\./, '');
  return /^(?:[\p{L}\p{M}\p{N}_-]+\.)+(?:xn--[a-z0-9-]+|[\p{L}\p{M}]{2,})$/u.test(host) ? host : null;
}

const LABEL = String.raw`[\p{L}\p{M}\p{N}_-]+`;
const HOST = String.raw`(?:${LABEL}\.)+(?:xn--[a-zA-Z0-9-]+|[\p{L}\p{M}]{2,})`;
const IN_TEXT = [
  // Email addresses.
  new RegExp(String.raw`[^\s@|,;:<>()"']+@(${HOST})`, 'gu'),
  // Links.
  new RegExp(String.raw`(?:https?://|\bwww\.)((?:[^\s/|,;:<>()"'?#\[\]]+))`, 'giu'),
  // A bare address such as "acme.com"; only the common endings, so "Inc.Co" is not taken for one.
  new RegExp(String.raw`(?<![\p{L}\p{M}\p{N}_@./-])((?:${LABEL}\.)+(?:com|net|org|biz|info))(?![\p{L}\p{M}\p{N}_@-]|\.[\p{L}\p{N}])`, 'giu'),
];

/**
 * Domains ignored for every broker (a payment service on many brokers' rate cons). The saved list is put here
 * when the Batches page loads it, so every place that reads domains from pages leaves them out.
 */
let ignoredEverywhere = new Set<string>();
export const setIgnoredDomains = (domains: string[]) => {
  ignoredEverywhere = new Set(domains.map((d) => d.trim().toLowerCase()));
};
export const isIgnoredDomain = (domain: string) => ignoredEverywhere.has(domain.trim().toLowerCase());

/** Every domain written on these pages, except those ignored for every broker. */
export function findPageDomains(pages: PdfPage[]): FoundDomain[] {
  const found = new Map<string, Set<string>>();
  for (const page of pages) {
    const text = page.lines.join('\n').normalize('NFKC');
    for (const pattern of IN_TEXT) {
      for (const match of text.matchAll(pattern)) {
        const host = cleanHost(match[1]);
        if (!host) continue;
        const domain = registrableDomain(host);
        if (ignoredEverywhere.has(domain)) continue;
        const hosts = found.get(domain) ?? new Set<string>();
        found.set(domain, hosts.add(host));
      }
    }
  }
  return [...found].sort(([a], [b]) => a.localeCompare(b)).map(([domain, hosts]) => ({ domain, hosts: [...hosts].sort() }));
}

/** Characters outside the plain ones a domain normally has, or their encoded form. */
export const hasUnusualCharacters = (host: string) => /[^a-z0-9._-]/.test(host) || /(^|\.)xn--/.test(host);

/** Letters from other alphabets that look like plain ones. */
const HOMOGLYPHS: Record<string, string> = {
  а: 'a', в: 'b', с: 'c', ԁ: 'd', е: 'e', ғ: 'f', ɡ: 'g', һ: 'h', і: 'i', ј: 'j', к: 'k', ӏ: 'l', м: 'm', п: 'n', о: 'o',
  р: 'p', ԛ: 'q', г: 'r', ѕ: 's', т: 't', ц: 'u', ѵ: 'v', ԝ: 'w', х: 'x', у: 'y', α: 'a', ο: 'o', ρ: 'p', ν: 'v',
  ι: 'i', κ: 'k', τ: 't', υ: 'u', χ: 'x', ɑ: 'a', ı: 'i', ł: 'l', ø: 'o',
};

/** What a name looks like at a glance: characters easily taken for one another are made the same. */
export function skeleton(name: string): string {
  return [...name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()]
    .map((c) => HOMOGLYPHS[c] ?? c)
    .join('')
    .replace(/[-_]/g, '')
    .replace(/rn/g, 'm')
    .replace(/vv/g, 'w')
    .replace(/0/g, 'o')
    .replace(/[1i|]/g, 'l')
    .replace(/5/g, 's')
    .replace(/3/g, 'e');
}

/** Letters to add, drop, change or swap with a neighbour to turn one word into the other. */
export function editDistance(a: string, b: string): number {
  const rows: number[][] = [Array.from({ length: b.length + 1 }, (_, j) => j)];
  for (let i = 1; i <= a.length; i += 1) {
    rows[i] = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) best = Math.min(best, rows[i - 2][j - 2] + 1);
      rows[i][j] = best;
    }
  }
  return rows[a.length][b.length];
}

const split = (domain: string) => {
  const [name, ...ending] = domain.split('.');
  return { name, ending: ending.join('.') };
};

/**
 * Why a domain looks like an imitation of a known one, or null when it does not. `own` compares with the
 * billed broker's domains, where far less likeness is enough than against another broker's.
 */
export function resemblance(found: FoundDomain, known: string, own: boolean): string | null {
  if (found.domain === known) return null;
  if (found.hosts.some((h) => `.${h}.`.includes(`.${known}.`))) return 'has the known address inside a different one';
  const seen = split(found.domain);
  const real = split(known);
  const shortest = own ? 3 : 6;
  if (seen.name === real.name) return real.name.length >= shortest ? 'same name, different ending' : null;
  if (skeleton(seen.name) === skeleton(real.name) && real.name.length >= 3) {
    return seen.name.replace(/-/g, '') === real.name.replace(/-/g, '') ? 'differs by a hyphen' : 'uses look-alike characters';
  }
  const off = editDistance(seen.name, real.name);
  const allowed = real.name.length >= 8 && own ? 2 : real.name.length >= shortest ? 1 : 0;
  if (off <= allowed) return `spelled ${off} letter${off === 1 ? '' : 's'} differently`;
  if (!own) return null;
  const [plainSeen, plainReal] = [skeleton(seen.name), skeleton(real.name)];
  if (real.name.length >= 4 && plainSeen.includes(plainReal)) return 'adds to the name';
  if (seen.name.length >= 5 && plainReal.startsWith(plainSeen)) return 'drops part of the name';
  return null;
}
