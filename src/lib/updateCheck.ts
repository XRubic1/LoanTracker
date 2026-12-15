export interface PublishedVersion {
  id?: string;
  /** Time (ms) of the last release marked urgent. */
  urgentSince?: number;
}

export type UpdateKind = 'none' | 'normal' | 'urgent';

/** What an open tab running build `current` (its build time in ms) should do about the published version. */
export function updateKind(current: string, published: PublishedVersion): UpdateKind {
  if (!published.id || published.id === current) return 'none';
  // Also urgent when an ordinary release followed the urgent one before this tab checked.
  return Number(published.urgentSince ?? 0) > Number(current) ? 'urgent' : 'normal';
}
