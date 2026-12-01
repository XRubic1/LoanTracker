/**
 * Part of the page shown in a browser window of its own, which can go anywhere, including another screen. The
 * content stays part of this page (its state and saves are unchanged); only where it is drawn differs.
 */
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

const NAME = 'opsdesk-teach';
const PLACE_KEY = 'opsdesk.teachPopup';

interface Place {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Where the window was last left on this computer. */
function remembered(): Place | null {
  try {
    const place = JSON.parse(window.localStorage.getItem(PLACE_KEY) ?? 'null') as Place | null;
    return place && [place.x, place.y, place.w, place.h].every(Number.isFinite) && place.w > 200 && place.h > 200 ? place : null;
  } catch {
    return null;
  }
}

/**
 * Open the window, or bring forward the one already open. Call this straight from a click, or the browser may
 * block it; null means it did.
 */
export function openPopup(): Window | null {
  const place = remembered() ?? {
    w: 900,
    h: Math.max(500, window.screen.availHeight - 120),
    x: window.screenX + Math.max(0, window.outerWidth - 940),
    y: window.screenY + 40,
  };
  const popup = window.open(
    '',
    NAME,
    `popup=yes,width=${Math.round(place.w)},height=${Math.round(place.h)},left=${Math.round(place.x)},top=${Math.round(place.y)}`
  );
  popup?.focus();
  return popup;
}

/** Which mounting holds each window, so a hand-over to the next one does not close it. */
const holders = new WeakMap<Window, number>();

export function PopupWindow({
  target,
  title,
  onClose,
  children,
}: {
  /** From `openPopup`. */
  target: Window;
  title: string;
  /** Called when the person closes the window. */
  onClose: () => void;
  /** Laid out in a column that fills the window. */
  children: React.ReactNode;
}) {
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const closed = useRef(onClose);
  closed.current = onClose;

  useEffect(() => {
    const holder = (holders.get(target) ?? 0) + 1;
    holders.set(target, holder);
    const doc = target.document;

    // The window starts empty: it needs this page's styles and theme.
    const base = doc.createElement('base');
    base.href = document.baseURI;
    const styles = [...document.querySelectorAll('style, link[rel="stylesheet"]')].map((node) => {
      const copy = doc.importNode(node, true) as HTMLElement;
      if (node instanceof HTMLLinkElement) (copy as HTMLLinkElement).href = node.href;
      return copy;
    });
    doc.head.replaceChildren(base, ...styles);
    const dress = () => {
      for (const name of ['data-theme', 'class', 'lang']) {
        const value = document.documentElement.getAttribute(name);
        if (value == null) doc.documentElement.removeAttribute(name);
        else doc.documentElement.setAttribute(name, value);
      }
      doc.body.className = document.body.className;
    };
    dress();
    const theme = new MutationObserver(dress);
    theme.observe(document.documentElement, { attributes: true });

    const area = doc.createElement('div');
    area.className = 'flex flex-col overflow-hidden bg-panel text-ink';
    area.style.height = '100vh';
    doc.body.style.margin = '0';
    doc.body.replaceChildren(area);
    setRoot(area);

    // Closing or reloading the window removes what was drawn in it. Its place is noted while it is open.
    const watch = window.setInterval(() => {
      if (target.closed || !area.isConnected || target.document !== doc) {
        closed.current();
        return;
      }
      try {
        const place: Place = { x: target.screenX, y: target.screenY, w: target.innerWidth, h: target.innerHeight };
        if (place.w > 200 && place.h > 200) window.localStorage.setItem(PLACE_KEY, JSON.stringify(place));
      } catch {
        // Without storage the window opens in its usual place next time.
      }
    }, 400);
    // The window cannot work without this page, so it goes when the page does.
    const leave = () => target.close();
    window.addEventListener('pagehide', leave);

    return () => {
      window.clearInterval(watch);
      window.removeEventListener('pagehide', leave);
      theme.disconnect();
      area.remove();
      // Closed only if nothing else takes the window over straight away.
      window.setTimeout(() => {
        if (holders.get(target) === holder && !target.closed) target.close();
      }, 0);
    };
  }, [target]);

  useEffect(() => {
    if (!target.closed) target.document.title = title;
  }, [target, title]);

  return root ? createPortal(children, root) : null;
}
