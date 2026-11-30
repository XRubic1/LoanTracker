/**
 * A formatted email signature: HTML pasted or imported from Outlook, cleaned, plus an optional logo.
 * Outlook's HTML points its pictures at files on the computer, which a web page may not read, so each such
 * picture becomes a "logo slot" that the chosen logo fills, keeping its place in the signature.
 * These functions need a browser.
 */

export interface SignatureLogo {
  /** "data:image/png;base64,..." */
  dataUrl: string;
  /** Shown width in the email, in pixels. */
  width: number;
}

const HTML_KEY = 'opsdesk.emailSignatureHtml';
/** The earlier plain-text signature, still read once so nobody loses it. */
const TEXT_KEY = 'opsdesk.emailSignature';
const LOGO_KEY = 'opsdesk.emailSignatureLogo';

const KEEP = new Set(
  'a b br center div em font h1 h2 h3 h4 h5 h6 hr i img li ol p span strong sub sup table tbody td tfoot th thead tr u ul'.split(' ')
);
/** Removed together with everything inside them; other unknown elements keep their contents. */
const DROP = new Set(
  'applet base embed form head iframe input link meta noscript object script select style svg template textarea title xml'.split(' ')
);
const ATTRIBUTES = new Set(
  'align alt bgcolor border cellpadding cellspacing color colspan face height rowspan size style valign width'.split(' ')
);

/** Outlook keeps much of the look in a style block; copy those rules onto the elements themselves. */
function inlineStyles(doc: Document) {
  const css = [...doc.querySelectorAll('style')].map((s) => s.textContent ?? '').join('\n');
  if (!css.trim()) return;
  const sheet = new CSSStyleSheet();
  try {
    sheet.replaceSync(css.replace(/<!--|-->/g, ''));
  } catch {
    return;
  }
  const added = new Map<Element, string>();
  for (const rule of [...sheet.cssRules]) {
    if (!(rule instanceof CSSStyleRule) || !rule.style.cssText) continue;
    let matches: Element[] = [];
    try {
      matches = [...doc.body.querySelectorAll(rule.selectorText)];
    } catch {
      continue;
    }
    for (const el of matches) added.set(el, `${added.get(el) ?? ''}${rule.style.cssText};`);
  }
  // The element's own style comes last, so it still wins.
  for (const [el, style] of added) el.setAttribute('style', `${style}${el.getAttribute('style') ?? ''}`);
}

function clean(el: Element) {
  for (const child of [...el.children]) {
    const tag = child.tagName.toLowerCase();
    if (DROP.has(tag)) {
      child.remove();
      continue;
    }
    clean(child);
    if (!KEEP.has(tag)) {
      child.replaceWith(...child.childNodes);
      continue;
    }
    const src = child.getAttribute('src') ?? '';
    const href = child.getAttribute('href') ?? '';
    const isSlot = child.hasAttribute('data-logo');
    for (const { name } of [...child.attributes]) {
      if (!ATTRIBUTES.has(name.toLowerCase())) child.removeAttribute(name);
    }
    const style = child.getAttribute('style');
    if (style && /url\s*\(|expression\s*\(|@import/i.test(style)) child.removeAttribute('style');
    if (tag === 'a' && /^(https?:|mailto:|tel:)/i.test(href.trim())) child.setAttribute('href', href.trim());
    if (tag === 'img') {
      if (!isSlot && /^(data:image\/(png|jpe?g|gif|webp);base64,|https:\/\/)/i.test(src)) child.setAttribute('src', src);
      else child.setAttribute('data-logo', '');
    }
  }
}

/** Safe HTML to keep, from whatever was pasted or imported. */
export function sanitizeSignature(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  inlineStyles(doc);
  clean(doc.body);
  return doc.body.innerHTML.trim();
}

/** Fill the first logo slot with the logo (adding one at the end if there is none) and empty the rest. */
export function applyLogo(root: Element, logo: SignatureLogo | null) {
  let slots = [...root.querySelectorAll('img[data-logo]')];
  if (logo && slots.length === 0) {
    const line = root.ownerDocument.createElement('div');
    const img = root.ownerDocument.createElement('img');
    img.setAttribute('data-logo', '');
    line.appendChild(img);
    root.appendChild(line);
    slots = [img];
  }
  slots.forEach((img, index) => {
    if (logo && index === 0) {
      img.setAttribute('src', logo.dataUrl);
      img.setAttribute('width', String(Math.round(logo.width)));
      img.setAttribute('alt', 'Logo');
      img.removeAttribute('height');
      (img as HTMLElement).style.height = 'auto';
      (img as HTMLElement).style.width = `${Math.round(logo.width)}px`;
    } else {
      img.removeAttribute('src');
    }
  });
}

/** The signature as it goes into an email: logo filled in and empty slots removed. */
export function signatureForEmail(html: string, logo: SignatureLogo | null): string {
  const doc = new DOMParser().parseFromString(sanitizeSignature(html), 'text/html');
  applyLogo(doc.body, logo);
  for (const img of [...doc.body.querySelectorAll('img:not([src])')]) img.remove();
  const empty = !doc.body.textContent?.trim() && !doc.body.querySelector('img');
  return empty ? '' : doc.body.innerHTML;
}

/** Outlook saves signature files in an older Windows encoding and says so inside the file. */
export async function readSignatureFile(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  const charset = /charset\s*=\s*["']?([\w-]+)/i.exec(new TextDecoder('latin1').decode(bytes.subarray(0, 4000)))?.[1];
  try {
    return new TextDecoder(charset ?? 'utf-8').decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

// Storage can be unavailable (private window, blocked data), so every access may fail quietly.

export function loadSignatureHtml(): string {
  try {
    const html = localStorage.getItem(HTML_KEY);
    if (html != null) return sanitizeSignature(html);
    const text = localStorage.getItem(TEXT_KEY) ?? '';
    const holder = document.createElement('div');
    holder.textContent = text;
    return holder.innerHTML.replace(/\r?\n/g, '<br>');
  } catch {
    return '';
  }
}

/** False when the browser would not keep it; it then lasts until the page is closed. */
export function saveSignatureHtml(html: string): boolean {
  try {
    localStorage.setItem(HTML_KEY, html);
    return true;
  } catch {
    return false;
  }
}

export function loadLogo(): SignatureLogo | null {
  try {
    const logo = JSON.parse(localStorage.getItem(LOGO_KEY) ?? 'null') as SignatureLogo | null;
    return logo?.dataUrl?.startsWith('data:image/') ? logo : null;
  } catch {
    return null;
  }
}

export function saveLogo(logo: SignatureLogo | null): boolean {
  try {
    if (logo) localStorage.setItem(LOGO_KEY, JSON.stringify(logo));
    else localStorage.removeItem(LOGO_KEY);
    return true;
  } catch {
    return false;
  }
}
