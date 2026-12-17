import { describe, expect, it } from 'vitest';
import { parseReviewLink, reviewUrl } from '@/lib/reviewLink';

describe('review window address', () => {
  it('reads back what it wrote, and ignores anything else', () => {
    const link = { accountId: 12, transKey: 507636, day: '2026-12-15' };
    expect(parseReviewLink(reviewUrl('/app/', link).slice('/app/'.length))).toEqual(link);
    expect(parseReviewLink('?review=12&day=2026-12-15')).toBeNull();
    expect(parseReviewLink('')).toBeNull();
  });
});
