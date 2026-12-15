import { createContext, useContext, useSyncExternalStore } from 'react';

/** Opt-in "new look" (dashboard v2). Off by default; the classic UI stays untouched. */
export const UI_V2_STORAGE_KEY = 'loan-tracker-ui-v2';

const listeners = new Set<() => void>();

function read(): boolean {
  try {
    return localStorage.getItem(UI_V2_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

let current = read();

export function setUiV2(next: boolean): void {
  current = next;
  try {
    localStorage.setItem(UI_V2_STORAGE_KEY, next ? '1' : '0');
  } catch {
    /* ignore storage failures */
  }
  listeners.forEach((l) => l());
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** For screens that only exist in the classic look (the AAA Fuel portal), whatever this browser has saved. */
export const ClassicOnly = createContext(false);

export function useUiV2(): [boolean, (next: boolean) => void] {
  const classicOnly = useContext(ClassicOnly);
  const on = useSyncExternalStore(subscribe, () => current, () => false);
  return [on && !classicOnly, setUiV2];
}
