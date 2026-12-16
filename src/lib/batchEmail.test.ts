import { describe, expect, it } from 'vitest';
import { mailtoLink } from './batchEmail';

describe('mailtoLink', () => {
  it('copies the team in', () => {
    expect(mailtoLink(['c@x.com'], 'Issues with batch #7', ['a@us.com', 'b@us.com'])).toBe('mailto:c@x.com?cc=a@us.com,b@us.com&subject=Issues%20with%20batch%20%237');
  });
  it('leaves CC out when there is nobody, or they are already addressed', () => {
    expect(mailtoLink(['rv@b.com'], 'Rate Verification')).toBe('mailto:rv@b.com?subject=Rate%20Verification');
    expect(mailtoLink(['A@us.com'], 'x', ['a@us.com'])).toBe('mailto:A@us.com?subject=x');
  });
});
