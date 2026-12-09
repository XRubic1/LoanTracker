/**
 * Operational broker status and score movement. The status is set only by a person; nothing here (and nothing in the
 * scoring) ever changes it. A recommendation is only text shown next to it. Pure.
 */

export const BROKER_STATUSES = ['normal', 'monitor', 'restricted', 'do_not_purchase'] as const;
export type BrokerStatus = (typeof BROKER_STATUSES)[number];

export const STATUS_LABEL: Record<BrokerStatus, string> = {
  normal: 'Normal',
  monitor: 'Monitor',
  restricted: 'Restricted',
  do_not_purchase: 'Do Not Purchase',
};

export const isStatus = (v: unknown): v is BrokerStatus => BROKER_STATUSES.includes(v as BrokerStatus);

/** A suggestion for a person to consider, based on the classification only; null when nothing stands out. */
export function recommendation(classificationKey: string | null | undefined, status: BrokerStatus): string | null {
  if (classificationKey === 'high' && (status === 'normal' || status === 'monitor')) return 'High risk score: consider setting this broker to Restricted.';
  if (classificationKey === 'elevated' && status === 'normal') return 'Elevated risk score: consider setting this broker to Monitor.';
  return null;
}

export interface Movement {
  /** Current minus previous (points); null when either is unknown. */
  delta: number | null;
  direction: 'improving' | 'deteriorating' | 'steady' | 'unknown';
}

/** Higher scores are better, so a rise is an improvement. Changes under half a point count as steady. */
export function movement(current: number | null | undefined, previous: number | null | undefined): Movement {
  if (current == null || previous == null) return { delta: null, direction: 'unknown' };
  const delta = Math.round((current - previous) * 10) / 10;
  return { delta, direction: Math.abs(delta) < 0.5 ? 'steady' : delta > 0 ? 'improving' : 'deteriorating' };
}

export interface SavedState {
  score: number | null;
  classification: string | null;
  configVersion: number | null;
}

/** Whether a fresh calculation differs from the last saved one enough to be worth a new history row. */
export function shouldRecord(last: SavedState | null, next: { score: number | null; classification: string | null; configVersion: number }): boolean {
  if (!last) return next.score !== null;
  if (last.configVersion !== next.configVersion) return true;
  if (last.classification !== next.classification) return true;
  if (last.score === null || next.score === null) return last.score !== next.score;
  return Math.abs(last.score - next.score) >= 0.05;
}
