/**
 * A second browser window that shows part of the page, so it can be dragged to another screen. What is shown in it is the same
 * React tree as in the main window (rendered into the new window through a portal), so it stays in step with the page without
 * any copying: change the invoice and the pop-out follows. The new window gets the main window's styles.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

const NAME = 'opsdesk-paperwork';

/** Copies the page's styles and theme into a new window so the same classes look the same there. */
function copyLook(from: Document, to: Document) {
  for (const attr of Array.from(from.documentElement.attributes)) to.documentElement.setAttribute(attr.name, attr.value);
  for (const attr of Array.from(from.body.attributes)) to.body.setAttribute(attr.name, attr.value);
  to.head.querySelectorAll('link[rel="stylesheet"], style').forEach((n) => n.remove());
  from.head.querySelectorAll('link[rel="stylesheet"], style').forEach((node) => {
    if (node instanceof HTMLLinkElement) {
      const link = to.createElement('link');
      link.rel = 'stylesheet';
      link.href = node.href;
      to.head.appendChild(link);
    } else {
      to.head.appendChild(node.cloneNode(true));
    }
  });
}

export function usePopOutWindow() {
  const [state, setState] = useState<{ win: Window; container: HTMLElement } | null>(null);
  const current = useRef<Window | null>(null);

  const close = useCallback(() => {
    const win = current.current;
    current.current = null;
    setState(null);
    if (win && !win.closed) win.close();
  }, []);

  /** Must be called from a click, or the browser blocks the window. Returns false when it was blocked. */
  const open = useCallback((title: string): boolean => {
    if (current.current && !current.current.closed) {
      current.current.focus();
      return true;
    }
    const win = window.open('', NAME, 'popup=yes,width=1100,height=900,left=60,top=40');
    if (!win) return false;
    win.document.title = title;
    copyLook(document, win.document);
    win.document.body.style.margin = '0';
    const container = win.document.createElement('div');
    container.style.cssText = 'display:flex;flex-direction:column;height:100vh;width:100vw;overflow:hidden';
    container.className = 'bg-surface text-ink';
    win.document.body.appendChild(container);
    // The page's keyboard shortcuts keep working while the pop-out has the focus.
    win.addEventListener('keydown', (e) => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: e.key, code: e.code, altKey: e.altKey, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, metaKey: e.metaKey, repeat: e.repeat, bubbles: true, cancelable: true }));
    });
    current.current = win;
    setState({ win, container });
    return true;
  }, []);

  // When the window is closed by hand, or the page goes away, the content returns to the main window.
  useEffect(() => {
    if (!state) return;
    const timer = window.setInterval(() => {
      if (state.win.closed) {
        current.current = null;
        setState(null);
      }
    }, 400);
    return () => window.clearInterval(timer);
  }, [state]);

  useEffect(
    () => () => {
      const win = current.current;
      current.current = null;
      if (win && !win.closed) win.close();
    },
    []
  );

  return { container: state?.container ?? null, win: state?.win ?? null, open, close };
}
