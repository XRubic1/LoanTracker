/** The address of one batch's review window: ?review=<login id>:<batch key>&day=YYYY-MM-DD */
export interface ReviewLink {
  accountId: number;
  transKey: number;
  day: string;
}

export const reviewUrl = (path: string, link: ReviewLink) => `${path}?review=${link.accountId}:${link.transKey}&day=${link.day}`;

export function parseReviewLink(search: string): ReviewLink | null {
  const query = new URLSearchParams(search);
  const found = /^(\d+):(\d+)$/.exec(query.get('review') ?? '');
  const day = query.get('day') ?? '';
  return found && /^\d{4}-\d{2}-\d{2}$/.test(day) ? { accountId: Number(found[1]), transKey: Number(found[2]), day } : null;
}
