/** The old GitHub Pages address shows a warning at the top, on every screen, pointing people to the new one. */
export const NEW_APP_URL = 'https://tru-opsdesk.vercel.app';

/** The day this address stops being used (the start of that day, local time): 10 days after the notice went out on 18 Dec 2026. */
export const OLD_LINK_ENDS = new Date(2026, 11, 28);

/** Whole days left before the old link goes inactive; 0 once the day has come. */
export function daysLeft(now = new Date()): number {
  return Math.max(0, Math.ceil((OLD_LINK_ENDS.getTime() - now.getTime()) / 86_400_000));
}

/** The line shown on the old address. */
export function movedMessage(days: number): string {
  if (days <= 0) return 'This link is no longer active. OpsDesk now lives at ';
  const when = days === 1 ? 'Last day: this link goes inactive tomorrow' : `${days} days until this link goes inactive`;
  return `${when}. OpsDesk has a new home, so please switch to `;
}

export function installMovedBanner(host = window.location.hostname): void {
  if (!host.endsWith('github.io')) return;
  const bar = document.createElement('div');
  bar.setAttribute('role', 'alert');
  bar.style.cssText = 'flex:none;padding:10px 16px;text-align:center;background:#f59e0b;color:#111;font-size:14px;font-weight:600;';
  const link = document.createElement('a');
  link.href = NEW_APP_URL;
  link.textContent = NEW_APP_URL.replace('https://', '');
  link.style.cssText = 'color:#111;text-decoration:underline;';
  bar.append(movedMessage(daysLeft()), link, ' and bookmark it.');
  document.body.prepend(bar);
  // The page is exactly one screen tall: stack the warning on top and let the app take what is left.
  document.body.style.display = 'flex';
  document.body.style.flexDirection = 'column';
  const root = document.getElementById('root');
  if (root) {
    root.style.flex = '1';
    root.style.minHeight = '0';
    root.style.overflow = 'auto';
  }
}
