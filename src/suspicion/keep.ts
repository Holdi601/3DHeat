/**
 * What the detector keeps on this PC between checks (IndexedDB, nothing leaves the browser):
 *
 * - `results`: each analysed match, by its file, so a match is read once.
 * - `compare`: the same matches cut down to their measures, without player names or moments: what later checks
 *   are compared with, so that one new match alone is judged against everything checked before - where players
 *   usually look on that map, how fast they usually are.
 */

import { ANALYSIS_VERSION, type MatchResult } from './analyse';

const DB = 'heat3d-suspicion';
const RESULTS = 'results';
const COMPARE = 'compare';
/** At most this many earlier matches are compared with (about 0.3 MB each): those of the same maps first. */
export const COMPARE_MOST = 300;

let opened: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  opened ??= new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB, 2);
      req.onupgradeneeded = () => {
        for (const s of [RESULTS, COMPARE]) if (!req.result.objectStoreNames.contains(s)) req.result.createObjectStore(s);
      };
      req.onsuccess = () => {
        // A newer page wants to change the store: let it.
        req.result.onversionchange = () => {
          req.result.close();
          opened = null;
        };
        resolve(req.result);
      };
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return opened;
}

function ask<T>(store: string, mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | null> {
  return openDb().then((db) => {
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const r = run(db.transaction(store, mode).objectStore(store));
        r.onsuccess = () => resolve(r.result ?? null);
        // A full or blocked store: the result is not kept, nothing else changes.
        r.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  });
}

export function fileKey(files: File[]): string {
  return [ANALYSIS_VERSION, ...files.map((f) => `${f.name}:${f.size}:${f.lastModified}`)].join('|');
}

export function keptResult(key: string): Promise<MatchResult | null> {
  return ask<MatchResult>(RESULTS, 'readonly', (s) => s.get(key));
}

/** A player's key as it is kept to compare with: tells the same player again, says nothing about who it is (many games' keys are names). */
export function hiddenKey(key: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < key.length; i++) {
    a = Math.imul(a ^ key.charCodeAt(i), 2654435761);
    b = Math.imul(b ^ key.charCodeAt(i), 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return `#${(b >>> 0).toString(36)}${(a >>> 0).toString(36)}`;
}

/** A match's measures alone: no names, no moments. */
export function measuresOnly(r: MatchResult): MatchResult {
  return { ...r, match: hiddenKey(r.match), source: '', players: r.players.map((p) => ({ key: hiddenKey(p.key), name: '', team: p.team, ...(p.bot ? { bot: true } : {}) })), blocks: r.blocks.map((b) => ({ ...b, picks: [] })), rounds: [] };
}

const compareKey = (r: MatchResult, key: string) => `${ANALYSIS_VERSION}\n${r.game}\n${r.map}\n${hiddenKey(key)}`;

export async function keepResult(key: string, r: MatchResult): Promise<void> {
  await ask(RESULTS, 'readwrite', (s) => s.put(r, key));
  await ask(COMPARE, 'readwrite', (s) => s.put(measuresOnly(r), compareKey(r, key)));
}

/** Which of the kept matches to compare with: the same games', the same maps' first, newest version only. */
export function chooseCompared(keys: string[], games: Set<string>, maps: Set<string>, most = COMPARE_MOST): string[] {
  const mine = keys.filter((k) => {
    const [v, game] = k.split('\n');
    return v === String(ANALYSIS_VERSION) && games.has(game);
  });
  const same = mine.filter((k) => maps.has(k.split('\n')[2]));
  const other = mine.filter((k) => !maps.has(k.split('\n')[2]));
  return [...same, ...other].slice(0, most);
}

/** Kept matches with the players of these results under their own keys again: a player is never compared with themselves. */
export function knownAgain(kept: MatchResult[], results: MatchResult[]): MatchResult[] {
  const back = new Map(results.flatMap((r) => r.players.map((p) => [hiddenKey(p.key), p.key] as const)));
  return kept.map((r) => ({ ...r, players: r.players.map((p) => ({ ...p, key: back.get(p.key) ?? p.key })) }));
}

/** The matches checked before, to compare the given ones with. */
export async function comparedWith(results: MatchResult[]): Promise<MatchResult[]> {
  const keys = ((await ask<IDBValidKey[]>(COMPARE, 'readonly', (s) => s.getAllKeys())) ?? []).map(String);
  const now = new Set(results.map((r) => hiddenKey(r.match)));
  const out: MatchResult[] = [];
  for (const k of chooseCompared(keys, new Set(results.map((r) => r.game)), new Set(results.map((r) => r.map)))) {
    const r = await ask<MatchResult>(COMPARE, 'readonly', (s) => s.get(k));
    if (r && !now.has(r.match)) out.push(r);
  }
  return knownAgain(out, results);
}

/** Throw away what an older version of the detector kept. */
export async function dropOld(): Promise<void> {
  for (const [store, sep] of [[RESULTS, '|'], [COMPARE, '\n']] as const) {
    const keys = (await ask<IDBValidKey[]>(store, 'readonly', (s) => s.getAllKeys())) ?? [];
    for (const k of keys) if (!String(k).startsWith(`${ANALYSIS_VERSION}${sep}`)) await ask(store, 'readwrite', (s) => s.delete(k));
  }
}

/** Forget every match checked so far. */
export async function forgetAll(): Promise<void> {
  await ask(RESULTS, 'readwrite', (s) => s.clear());
  await ask(COMPARE, 'readwrite', (s) => s.clear());
}
