/** The old GitHub Pages address shows a warning at the top, on every screen, pointing people to the new one. */
export const NEW_APP_URL = 'https://tru-opsdesk.vercel.app';

export function installMovedBanner(host = window.location.hostname): void {
  if (!host.endsWith('github.io')) return;
  const bar = document.createElement('div');
  bar.setAttribute('role', 'alert');
  bar.style.cssText = 'flex:none;padding:10px 16px;text-align:center;background:#f59e0b;color:#111;font-size:14px;font-weight:600;';
  const link = document.createElement('a');
  link.href = NEW_APP_URL;
  link.textContent = NEW_APP_URL.replace('https://', '');
  link.style.cssText = 'color:#111;text-decoration:underline;';
  bar.append('OpsDesk is moving to a new address. Please start using ', link, ' and bookmark it.');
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
