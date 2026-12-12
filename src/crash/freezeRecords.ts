/**
 * The browser freeze watchdog's records (`freezeWatch.ts`, `freezeWorker.ts`): one per page that is stuck now, kept
 * in IndexedDB by the page's watchdog worker while its page does not answer and removed when it answers again. A
 * record whose worker stopped updating it is a page that ended while it was stuck (closed, reloaded, killed): the
 * next page reports it. No DOM here: the worker uses it too.
 */

export interface FreezeRecord {
  /** The page's own id (random, a page load). */
  page: string;
  /** Wall-clock ms of the page's last answer. */
  since: number;
  /** Wall-clock ms the worker last saw it still stuck. */
  updated: number;
}

/** Where records live (IndexedDB; a map in tests). */
export interface FreezeStore {
  put(r: FreezeRecord): Promise<void>;
  remove(page: string): Promise<void>;
  all(): Promise<FreezeRecord[]>;
}

const DB = 'heat3d-freeze';
const STORE = 'stuck';

export function idbFreezeStore(): FreezeStore {
  const open = (): Promise<IDBDatabase | null> =>
    new Promise((resolve) => {
      if (typeof indexedDB === 'undefined') return resolve(null);
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'page' });
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => resolve(null);
    });
  const tx = async <T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest | null, empty: T): Promise<T> => {
    const d = await open();
    if (!d) return empty;
    const v = await new Promise<T>((resolve) => {
      try {
        const t = d.transaction(STORE, mode);
        const req = fn(t.objectStore(STORE));
        t.oncomplete = () => resolve(((req?.result as T | undefined) ?? empty) as T);
        t.onerror = () => resolve(empty);
        t.onabort = () => resolve(empty);
      } catch {
        resolve(empty);
      }
    });
    d.close();
    return v;
  };
  return {
    put: (r) => tx('readwrite', (s) => s.put(r), undefined),
    remove: (page) => tx('readwrite', (s) => s.delete(page), undefined),
    all: async () => {
      const v = await tx<FreezeRecord[]>('readonly', (s) => s.getAll(), []);
      return Array.isArray(v) ? v.filter((r) => r && typeof r.page === 'string' && Number.isFinite(r.since) && Number.isFinite(r.updated)) : [];
    },
  };
}
