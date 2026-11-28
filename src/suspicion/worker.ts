/**
 * The detector's worker: reads matches and runs every signal on them
 * (`analyse.ts`), each result kept in IndexedDB by file so a match is read
 * once; and on request explains one moment (`explain.ts`).
 */

import { analyseMatch, ANALYSIS_VERSION, type MatchResult } from './analyse';
import { explainMoment, type ExplainRequest } from './explain';
import { gameOf } from './registry';
import type { MatchInput } from './types';

type Request =
  | { id: number; kind: 'analyse'; game: string; files: File[] }
  | ({ id: number; kind: 'explain'; game: string; files: File[] } & ExplainRequest);

const DB = 'heat3d-suspicion';
const STORE = 'results';

function cacheKey(files: File[]): string {
  return [ANALYSIS_VERSION, ...files.map((f) => `${f.name}:${f.size}:${f.lastModified}`)].join('|');
}

function openDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function cached(key: string): Promise<MatchResult | null> {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const r = db.transaction(STORE).objectStore(STORE).get(key);
      r.onsuccess = () => resolve((r.result as MatchResult) ?? null);
      r.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function keep(key: string, value: MatchResult): Promise<void> {
  const db = await openDb();
  if (!db) return;
  try {
    db.transaction(STORE, 'readwrite').objectStore(STORE).put(value, key);
  } catch {
    /* a full or blocked store: the result is not kept, nothing else changes */
  }
}

/** The last match read, for explaining its moments without reading it again. */
let last: { key: string; input: MatchInput } | null = null;

async function load(game: string, files: File[]): Promise<MatchInput> {
  const key = cacheKey(files);
  if (last?.key === key) return last.input;
  const g = gameOf(game);
  if (!g) throw new Error(`no detector for ${game}`);
  const input = await g.load(files);
  last = { key, input };
  return input;
}

self.onmessage = async (ev: MessageEvent<Request>) => {
  const msg = ev.data;
  try {
    if (msg.kind === 'analyse') {
      const key = cacheKey(msg.files);
      const hit = await cached(key);
      if (hit && hit.version === ANALYSIS_VERSION) {
        (self as unknown as Worker).postMessage({ id: msg.id, ok: true, result: hit, cached: true });
        return;
      }
      const input = await load(msg.game, msg.files);
      const result = analyseMatch(input, (done, of) => (self as unknown as Worker).postMessage({ id: msg.id, progress: done / of }));
      await keep(key, result);
      (self as unknown as Worker).postMessage({ id: msg.id, ok: true, result });
    } else {
      const input = await load(msg.game, msg.files);
      (self as unknown as Worker).postMessage({ id: msg.id, ok: true, result: explainMoment(input, msg) });
    }
  } catch (e) {
    (self as unknown as Worker).postMessage({ id: msg.id, ok: false, error: e instanceof Error ? e.message : String(e) });
  }
};
