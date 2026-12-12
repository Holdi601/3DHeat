/**
 * Picked and dropped files kept for the next page (FB12-R stability): where the browser has the File System Access
 * API (Chrome, Edge), files and folders are picked with `showOpenFilePicker` / `showDirectoryPicker` and taken from a
 * drop with `getAsFileSystemHandle`, and the handles of what was loaded are kept in IndexedDB. After a reload (a crash,
 * a freeze, F5) the workspace's data comes back from them: by itself where the browser still allows reading them
 * (Chrome's "Allow on every visit"), else with one click ("Open my files again"), which asks the browser once.
 *
 * Browsers without the API (Firefox, Safari) keep nothing: the data panel says the files need picking again.
 * Automated browsers (`navigator.webdriver`) pick through the plain file input, which is the one automation can fill.
 *
 * What is kept: the handles of the roots picked (a folder, or each file) and the paths under them of the files that
 * were loaded; never the data itself.
 */

import { create } from 'zustand';
import { notePick } from '../usage/hooks';
import { openPicker, type PickedFile } from './filePick';

/** The handles this module uses (a subset of `FileSystemHandle`), so tests can stand in for them. */
export interface FileHandleLike {
  kind: 'file';
  name: string;
  getFile(): Promise<File>;
  queryPermission?(o: { mode: 'read' }): Promise<PermissionState>;
  requestPermission?(o: { mode: 'read' }): Promise<PermissionState>;
}
export interface DirHandleLike {
  kind: 'directory';
  name: string;
  values(): AsyncIterable<DirHandleLike | FileHandleLike>;
  queryPermission?(o: { mode: 'read' }): Promise<PermissionState>;
  requestPermission?(o: { mode: 'read' }): Promise<PermissionState>;
}
export type HandleLike = FileHandleLike | DirHandleLike;

/** What is kept: the roots, and the paths of the loaded files (as `PickedFile.relativePath`). */
export interface KeptHandles {
  v: 1;
  savedAt: number;
  roots: HandleLike[];
  paths: string[];
}

/** Where kept handles live (IndexedDB in the page; a map in tests). */
export interface HandleStore {
  get(): Promise<KeptHandles | null>;
  put(v: KeptHandles | null): Promise<void>;
}

const DB = 'heat3d-file-handles';
const STORE = 'handles';
const KEY = 'workspace';
/** Folders deeper than this under a picked one are not walked (as a drop, `filePick.ts`). */
const MAX_DEPTH = 12;
/** Files read at once while a folder is listed. */
const BATCH = 64;

const DATA_ACCEPT = ['.3dheat', '.parquet', '.pq', '.csv', '.tsv', '.txt', '.acmi', '.json', '.jsonl', '.gz', '.gpx', '.kml', '.kmz', '.nmea', '.nma', '.igc', '.fit', '.glb', '.gltf'];

type OpenFilePicker = (o?: { multiple?: boolean; id?: string; types?: Array<{ description: string; accept: Record<string, string[]> }>; excludeAcceptAllOption?: boolean }) => Promise<FileHandleLike[]>;
type DirPicker = (o?: { id?: string; mode?: 'read' }) => Promise<DirHandleLike>;

function g(): { showOpenFilePicker?: OpenFilePicker; showDirectoryPicker?: DirPicker; navigator?: { webdriver?: boolean } } {
  return globalThis as unknown as ReturnType<typeof g>;
}

/** Whether this browser can keep file handles (File System Access and IndexedDB). */
export function handlesSupported(): boolean {
  const w = g();
  return typeof w.showOpenFilePicker === 'function' && typeof w.showDirectoryPicker === 'function' && typeof indexedDB !== 'undefined';
}

/** Whether picks go through the File System Access pickers: supported, and not an automated browser. */
export function handlePickersUsable(): boolean {
  return handlesSupported() && !g().navigator?.webdriver;
}

// ------------------------------------------------------------------ which root a file came from

/** The handle each picked or dropped file came from (its folder's, or its own). */
const rootOf = new WeakMap<File, HandleLike>();

/** Notes the root a pick's files came from. */
export function noteRoot(files: Iterable<PickedFile>, root: HandleLike): void {
  for (const f of files) rootOf.set(f.file, root);
}

/** For tests: the root noted for a file. */
export function rootOfFile(f: File): HandleLike | undefined {
  return rootOf.get(f);
}

/**
 * The roots of a drop (`getAsFileSystemHandle`), asked for while the drop event runs (the list is gone after): call
 * this first, synchronously, then `noteDropRoots` once the files are listed.
 */
export function grabDropHandles(dt: DataTransfer): Array<Promise<HandleLike | null>> {
  const out: Array<Promise<HandleLike | null>> = [];
  try {
    for (const item of Array.from(dt.items)) {
      if (item.kind !== 'file') continue;
      const get = (item as DataTransferItem & { getAsFileSystemHandle?: () => Promise<HandleLike | null> }).getAsFileSystemHandle;
      if (typeof get !== 'function') continue;
      out.push(get.call(item).catch(() => null));
    }
  } catch {
    // No handles from this drop.
  }
  return out;
}

/** Matches a drop's handles to its files: a folder's are those under its name, a file's the one of its name. */
export async function noteDropRoots(files: PickedFile[], handles: Array<Promise<HandleLike | null>>): Promise<void> {
  if (!handles.length) return;
  const roots = (await Promise.all(handles)).filter((h): h is HandleLike => !!h);
  for (const h of roots) {
    const mine = h.kind === 'directory' ? files.filter((f) => f.relativePath.startsWith(`${h.name}/`)) : files.filter((f) => f.relativePath === h.name);
    noteRoot(mine, h);
  }
}

// ------------------------------------------------------------------ picking

/** Every file under a folder handle, with its path under the folder's parent (`<folder>/<sub>/<file>`). */
export async function walkHandle(dir: DirHandleLike, maxDepth = MAX_DEPTH): Promise<PickedFile[]> {
  const out: PickedFile[] = [];
  const go = async (d: DirHandleLike, prefix: string, depth: number): Promise<void> => {
    const files: Array<{ h: FileHandleLike; path: string }> = [];
    const dirs: Array<{ h: DirHandleLike; path: string }> = [];
    for await (const e of d.values()) {
      if (e.kind === 'file') files.push({ h: e, path: `${prefix}${e.name}` });
      else if (depth < maxDepth) dirs.push({ h: e, path: `${prefix}${e.name}/` });
    }
    for (let i = 0; i < files.length; i += BATCH) {
      const got = await Promise.all(files.slice(i, i + BATCH).map(({ h, path }) => h.getFile().then((file) => ({ file, relativePath: path }), () => null)));
      for (const x of got) if (x) out.push(x);
    }
    for (const sub of dirs) await go(sub.h, sub.path, depth + 1);
  };
  await go(dir, `${dir.name}/`, 0);
  return out;
}

/**
 * Picks files or a folder, keeping where they came from (File System Access where usable, else the plain file
 * input, `openPicker`). Empty when cancelled.
 */
export async function pickData(directory: boolean, multiple = true): Promise<PickedFile[]> {
  if (!handlePickersUsable()) return openPicker(directory, multiple);
  const w = g();
  try {
    if (directory) {
      const h = await w.showDirectoryPicker!({ id: 'heat3d-data', mode: 'read' });
      const files = await walkHandle(h);
      noteRoot(files, h);
      if (files.length) notePick('folder', files.map((f) => f.file.name));
      return files;
    }
    const hs = await w.showOpenFilePicker!({
      multiple,
      id: 'heat3d-data',
      types: [{ description: '3DHeat data', accept: { 'application/octet-stream': DATA_ACCEPT } }],
      excludeAcceptAllOption: false,
    });
    const out: PickedFile[] = [];
    for (const h of hs) {
      try {
        const file = await h.getFile();
        const p = { file, relativePath: file.name };
        noteRoot([p], h);
        out.push(p);
      } catch {
        // Gone since it was picked: left out.
      }
    }
    if (out.length) notePick('files', out.map((f) => f.file.name));
    return out;
  } catch (e) {
    // Cancelled (AbortError), or the picker refused (a page in a frame, a blocked folder): the plain input then.
    if ((e as { name?: string })?.name === 'AbortError') return [];
    return openPicker(directory, multiple);
  }
}

// ------------------------------------------------------------------ keeping

function idbStore(): HandleStore {
  const open = (): Promise<IDBDatabase | null> =>
    new Promise((resolve) => {
      if (typeof indexedDB === 'undefined') return resolve(null);
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => resolve(null);
    });
  return {
    async get() {
      const d = await open();
      if (!d) return null;
      const v = await new Promise<KeptHandles | null>((resolve) => {
        try {
          const r = d.transaction(STORE, 'readonly').objectStore(STORE).get(KEY);
          r.onsuccess = () => resolve((r.result as KeptHandles | undefined) ?? null);
          r.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      });
      d.close();
      return v;
    },
    async put(v) {
      const d = await open();
      if (!d) return;
      await new Promise<void>((resolve) => {
        try {
          const tx = d.transaction(STORE, 'readwrite');
          if (v) tx.objectStore(STORE).put(v, KEY);
          else tx.objectStore(STORE).delete(KEY);
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
          tx.onabort = () => resolve();
        } catch {
          // A handle the browser cannot store: nothing kept.
          resolve();
        }
      });
      d.close();
    },
  };
}

let store: HandleStore | null = null;
const handleStore = (): HandleStore => (store ??= idbStore());

/** For tests: where handles are kept. */
export function setHandleStore(s: HandleStore | null): void {
  store = s;
}

/**
 * The data panel loaded this pick: the handles it came from are kept for the next page. `whole` when every file has
 * one; `some` when only some do (picked through the plain input, dropped by a browser without handles); `none`.
 * Nothing at all is kept then, so an older pick's handles never come back in place of this one's.
 */
export async function keepHandlesOf(picked: PickedFile[]): Promise<'whole' | 'some' | 'none'> {
  const roots: HandleLike[] = [];
  const paths: string[] = [];
  for (const p of picked) {
    const r = rootOf.get(p.file);
    if (!r) continue;
    if (!roots.includes(r)) roots.push(r);
    paths.push(p.relativePath || p.file.name);
  }
  await handleStore().put(roots.length ? { v: 1, savedAt: Date.now(), roots, paths } : null);
  return !roots.length ? 'none' : paths.length === picked.length ? 'whole' : 'some';
}

/** What was kept, or null. */
export function keptHandles(): Promise<KeptHandles | null> {
  return handleStore()
    .get()
    .catch(() => null);
}

/** Whether the browser lets the page read every root now (`granted`), would ask (`prompt`), or said no. */
export async function rootsPermission(roots: HandleLike[]): Promise<PermissionState> {
  let worst: PermissionState = 'granted';
  for (const r of roots) {
    let p: PermissionState;
    try {
      p = (await r.queryPermission?.({ mode: 'read' })) ?? 'granted';
    } catch {
      p = 'denied';
    }
    if (p === 'denied') return 'denied';
    if (p === 'prompt') worst = 'prompt';
  }
  return worst;
}

/**
 * The kept files, read again from their roots: the files whose path was loaded, nothing else under a folder.
 * `ask`: roots the browser would ask about are asked about (needs a click: the browser shows its prompt; Chrome
 * restores every handle of the page with one). Roots still not allowed, or gone, are left out and counted.
 */
export async function reopenKept(kept: KeptHandles, ask: boolean): Promise<{ files: PickedFile[]; refused: number }> {
  const want = new Set(kept.paths);
  const files: PickedFile[] = [];
  let refused = 0;
  for (const r of kept.roots) {
    let p: PermissionState;
    try {
      p = (await r.queryPermission?.({ mode: 'read' })) ?? 'granted';
      if (p === 'prompt' && ask) p = (await r.requestPermission?.({ mode: 'read' })) ?? 'denied';
    } catch {
      p = 'denied';
    }
    if (p !== 'granted') {
      refused++;
      continue;
    }
    try {
      if (r.kind === 'file') {
        const file = await r.getFile();
        const p2 = { file, relativePath: kept.paths.find((x) => x === file.name || x === r.name) ?? file.name };
        if (want.has(p2.relativePath) || want.has(r.name)) {
          noteRoot([p2], r);
          files.push(p2);
        }
      } else {
        const under = (await walkHandle(r)).filter((f) => want.has(f.relativePath));
        noteRoot(under, r);
        files.push(...under);
      }
    } catch {
      // Moved or deleted since: what is left still comes back.
      refused++;
    }
  }
  // In the order they were loaded (the dataset's id and its team colours follow the order).
  const order = new Map(kept.paths.map((p, i) => [p, i]));
  files.sort((a, b) => (order.get(a.relativePath) ?? 0) - (order.get(b.relativePath) ?? 0));
  return { files, refused };
}

// ------------------------------------------------------------------ the offer after a reload

/**
 * What the data panel offers after a reload put the workspace back without its data (`session/workspaceKeep.ts`):
 * `ask` - one click opens the kept files again; `busy` - reading them; `unsupported` - this browser cannot, pick
 * them again; `none` - nothing to say.
 */
export const useReopen = create<{ offer: 'none' | 'ask' | 'busy' | 'unsupported'; count: number; refused: number }>(() => ({ offer: 'none', count: 0, refused: 0 }));
