import { describe, expect, it } from 'vitest';
import {
  cleanHost,
  editDistance,
  findPageDomains,
  hasUnusualCharacters,
  registrableDomain,
  resemblance,
} from '@/lib/brokerDomains';
import type { PdfPage } from '@/lib/rateCon';

// Made-up brokers only.
const page = (text: string): PdfPage => ({ file: 'rc.pdf', page: 2, lines: text.split('\n') });
const found = (text: string) => findPageDomains([page(text)]).map((d) => d.domain);
const like = (domain: string, known = 'zorvex.com', own = true) =>
  resemblance(findPageDomains([page(`x@${domain}`)])[0] ?? { domain, hosts: [domain] }, known, own);

describe('domains on a page', () => {
  it('reads emails, links and bare addresses', () => {
    expect(
      found('Contact: Sam@Zorvex.com | www.quillhaul.net\nTrack at https://track.brindle.io/load?id=1\nSee marlowfreight.org.')
    ).toEqual(['brindle.io', 'marlowfreight.org', 'quillhaul.net', 'zorvex.com']);
  });

  it('keeps every address under the domain that has to be registered', () => {
    expect(findPageDomains([page('a@mail.zorvex.com b@zorvex.com')])).toEqual([
      { domain: 'zorvex.com', hosts: ['mail.zorvex.com', 'zorvex.com'] },
    ]);
    expect(registrableDomain('dispatch.acme.com.mx')).toBe('acme.com.mx');
    // Anyone can take a name on a hosting service, so the whole name counts.
    expect(registrableDomain('zorvex.onmicrosoft.com')).toBe('zorvex.onmicrosoft.com');
  });

  it('takes the real address when a name is put before an @', () => {
    expect(found('https://zorvex.com@evil-site.net/pay')).toContain('evil-site.net');
  });

  it('does not take sentences, figures or company endings for domains', () => {
    expect(found('Zorvex Inc.Co, total $1,250.00 due 12.05.2026, e.g. detention. File rc.pdf')).toEqual([]);
  });

  it('cuts off text that ran into the ending', () => {
    expect(found('Email: sam@zorvex.comPhone 555')).toEqual(['zorvex.com']);
  });

  it('keeps addresses written with letters from other alphabets', () => {
    const [cyrillic] = findPageDomains([page('pay@zоrvеx.com')]);
    expect(hasUnusualCharacters(cyrillic.domain)).toBe(true);
    expect(hasUnusualCharacters('xn--zrvex-9ub.com')).toBe(true);
    expect(hasUnusualCharacters('zorvex-freight.com')).toBe(false);
  });

  it('tidies a typed domain and refuses what is not one', () => {
    expect(cleanHost(' https://www.Zorvex.com/about ')).toBe('zorvex.com');
    expect(cleanHost('zorvex')).toBeNull();
    expect(cleanHost('two words.com')).toBeNull();
  });
});

describe('imitations of a known domain', () => {
  it.each([
    ['zorvx.com', 'a dropped letter'],
    ['zorrvex.com', 'an added letter'],
    ['zorvax.com', 'a changed letter'],
    ['zovrex.com', 'swapped letters'],
    ['zorvexx.com', 'a doubled letter'],
  ])('flags %s (%s)', (domain) => {
    expect(like(domain)).toBe('spelled 1 letter differently');
  });

  it.each([
    ['z0rvex.com', 'zorvex.com'],
    ['rnarlow.com', 'marlow.com'],
    ['quil1haul.com', 'quillhaul.com'],
    ['quiiihaul.com', 'quillhaul.com'],
    ['vvestvale.com', 'westvale.com'],
    ['zоrvеx.com', 'zorvex.com'],
    ['zórvex.com', 'zorvex.com'],
  ])('flags look-alike characters in %s', (domain, known) => {
    expect(like(domain, known)).toBe('uses look-alike characters');
  });

  it('flags a different ending', () => {
    expect(like('zorvex.co')).toBe('same name, different ending');
    expect(like('zorvex.net')).toBe('same name, different ending');
  });

  it('flags hyphens, added words, dropped words and a known address inside another', () => {
    expect(like('zor-vex.com')).toBe('differs by a hyphen');
    expect(like('zorvex-logistics.com')).toBe('adds to the name');
    expect(like('gozorvex.com')).toBe('adds to the name');
    expect(like('zorvex.com', 'zorvexfreight.com')).toBe('drops part of the name');
    expect(like('zorvex.com.secure-pay.net')).toBe('has the known address inside a different one');
  });

  it('allows two letters only in a long name', () => {
    expect(like('quilhaulin.com', 'quillhauling.com')).toBe('spelled 2 letters differently');
    expect(like('zrvx.com')).toBeNull();
  });

  it('catches a slip in a very short name', () => {
    expect(like('abz.com', 'abq.com')).toBe('spelled 1 letter differently');
    expect(like('abqq.com', 'abq.com')).toBe('spelled 1 letter differently');
  });

  it('leaves the real domain and unrelated ones alone', () => {
    expect(like('zorvex.com')).toBeNull();
    expect(like('mail.zorvex.com')).toBeNull();
    expect(like('brindlefreight.com')).toBeNull();
    expect(like('macrotrack.com')).toBeNull();
  });

  it('asks for much more likeness with another broker than with the billed one', () => {
    expect(like('zorvex-logistics.com', 'zorvex.com', false)).toBeNull();
    expect(like('abz.com', 'abq.com', false)).toBeNull();
    expect(like('zorvx.com', 'zorvex.com', false)).toBe('spelled 1 letter differently');
  });

  it('counts a swap of neighbours as one slip', () => {
    expect(editDistance('abcd', 'abdc')).toBe(1);
    expect(editDistance('abcd', 'abcd')).toBe(0);
    expect(editDistance('abc', 'xyz')).toBe(3);
  });
});
