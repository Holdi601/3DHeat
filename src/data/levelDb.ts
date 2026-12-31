/**
 * The level library's IndexedDB, shared by the library (main thread) and the
 * worker that writes large levels (`levelStoreWorker.ts`). Kept free of the
 * app's other modules so the worker loads nothing else.
 */

export const DB_NAME = '3dheat';
export const DB_VERSION = 1;
export const STORE = 'levels';

export function openLevelDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
  });
}

/** A stored level's geometry and pictures: everything a listing leaves out. */
export const PAYLOAD_FIELDS = [
  'blob',
  'vertices',
  'colours',
  'uvs',
  'atlas',
  'surface',
  'uvTiles',
  'tileRects',
  'uvBlend',
  'indices',
  'structureIndices',
  'structureEdges',
  'waterIndices',
  'breakables',
  'plants',
] as const;

/**
 * The stored levels' descriptions, in a database of their own: the levels' own store hands out a record only whole, so
 * a list read from it held every level of the library in memory at once, geometry and textures (four Siege maps kept:
 * gigabytes for a list of names, read again after every map loaded). Not a second store beside the levels: that takes a
 * new version of their database, which an older 3DHeat could not open any more.
 */
const LIST_DB = '3dheat-level-list';
const LIST_STORE = 'metas';

function openListDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(LIST_DB, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(LIST_STORE)) req.result.createObjectStore(LIST_STORE, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
  });
}

type Meta = Record<string, unknown> & { id: string };

function metaOf(record: unknown): Meta {
  const meta = { ...(record as Meta) };
  for (const f of PAYLOAD_FIELDS) delete meta[f];
  return meta;
}

/** One transaction on `store`, over with its answer. */
function asked<T>(db: IDBDatabase, store: string, mode: IDBTransactionMode, go: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(store, mode);
    const req = go(transaction.objectStore(store));
    transaction.oncomplete = () => resolve(req.result);
    transaction.onerror = () => reject(transaction.error ?? req.error ?? new Error('IndexedDB request failed'));
    transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB request aborted'));
  });
}

/**
 * Every record without its payload. A level the list does not know yet (kept by an older 3DHeat) is read once, one at
 * a time, and known from then on; a level deleted since leaves the list.
 */
export async function listLevelMetas(): Promise<unknown[]> {
  const db = await openLevelDb();
  // No list to be had (no room for one): every level is looked at, still one at a time.
  const list = await openListDb().catch(() => null);
  try {
    // The list before the levels: a level written in between is then read once more, not taken for a deleted one.
    const known = new Map<string, Meta>();
    if (list) for (const m of (await asked(list, LIST_STORE, 'readonly', (s) => s.getAll()).catch(() => [])) as Meta[]) known.set(m.id, m);
    const ids = (await asked(db, STORE, 'readonly', (s) => s.getAllKeys())) as string[];
    const metas: Meta[] = [];
    for (const id of ids) {
      let meta = known.get(id);
      if (!meta) {
        const record: unknown = await asked(db, STORE, 'readonly', (s) => s.get(id));
        if (!record) continue;
        meta = metaOf(record);
        await keepMeta(list, meta);
      }
      known.delete(id);
      metas.push(meta);
    }
    if (list) for (const gone of known.keys()) await asked(list, LIST_STORE, 'readwrite', (s) => s.delete(gone)).catch(() => undefined);
    return metas;
  } finally {
    db.close();
    list?.close();
  }
}

/** A description put on the list; one that will not go there is read from its level again next time. */
async function keepMeta(list: IDBDatabase | null, meta: Meta): Promise<void> {
  if (list) await asked(list, LIST_STORE, 'readwrite', (s) => s.put(meta)).catch(() => undefined);
}

/** Puts one record; resolves when the transaction has committed. */
export async function putLevelRecord(record: unknown): Promise<void> {
  const db = await openLevelDb();
  try {
    await asked(db, STORE, 'readwrite', (s) => s.put(record));
  } finally {
    db.close();
  }
  const list = await openListDb().catch(() => null);
  await keepMeta(list, metaOf(record));
  list?.close();
}
