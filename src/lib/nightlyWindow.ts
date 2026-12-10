/**
 * The nightly synchronisation window. pg_cron only knows UTC, while the job must run at 00:00 Europe/Skopje, which
 * is UTC+1 in winter and UTC+2 in summer. So the schedule fires often around that time and the job asks this question:
 * does the clock in Europe/Skopje read 00:00-02:59 right now? Pure.
 */

/** The hour (0-23) on the clock in Europe/Skopje at `now`. */
export function skopjeHour(now: Date = new Date()): number {
  return Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Skopje', hour: '2-digit', hourCycle: 'h23' }).format(now)) % 24;
}

/** Whether `now` is inside the nightly window (Skopje 00:00-02:59). */
export const inNightlyWindow = (now: Date = new Date()) => skopjeHour(now) <= 2;

/** Business hours for the hourly payment check: Monday to Friday, 08:00-17:59 on the clock in Europe/Skopje. */
export function inBusinessHours(now: Date = new Date()): boolean {
  const weekday = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Skopje', weekday: 'short' }).format(now);
  const hour = skopjeHour(now);
  return weekday !== 'Sat' && weekday !== 'Sun' && hour >= 8 && hour <= 17;
}
