/**
 * A small browser-side copy of what the Brokers page last read, so the page shows it at once on the next visit and
 * refreshes it in the background. It only ever holds data the signed-in user could read anyway, and is per browser.
 */
const DB = 'opsdesk-hub-cache';
const STORE = 'sources';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('No browser storage.'));
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Could not open the browser storage.'));
  });
}

export interface CacheEntry<T> {
  value: T;
  savedAt: number;
}

/** What was saved for this name, or null. Never throws: a page works without its cache. */
export async function readCache<T>(name: string): Promise<CacheEntry<T> | null> {
  try {
    const db = await open();
    return await new Promise((resolve) => {
      const req = db.transaction(STORE).objectStore(STORE).get(name);
      req.onsuccess = () => resolve((req.result as CacheEntry<T> | undefined) ?? null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function writeCache<T>(name: string, value: T): Promise<void> {
  try {
    const db = await open();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put({ value, savedAt: Date.now() } satisfies CacheEntry<T>, name);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    /* a full or blocked store only means the next visit reads again */
  }
}
