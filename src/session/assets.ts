/**
 * Assets the host shares with the session: levels, the catalogue and packs
 * from the host's catalogue folder, by content hash
 * (native/crates/session/src/share.rs).
 *
 * The host lists its catalogue (`/__heat3d/share`, the host's token only;
 * items marked confidential are flagged and need a second, warned
 * confirmation), agrees that it holds the rights to the items it picks
 * (`agreeShare`: per item, this session only, kept by the server, which
 * serves nothing without it), and shares them. A member lists what
 * is shared (`/api/shared`), fetches an item's manifest and then each file
 * by its SHA-256 (`/a/<hash>`), and checks every hash before using it. Maps
 * and models are held in this page's memory only, while the host shares them
 * and the session lasts (`sessionFiles.ts`); the host's own recordings
 * (`dataShare.ts`) are kept in a cache of the session by hash until this
 * browser leaves it (`sessionCache.ts`), and checked again when they are taken
 * from it, so a cache someone changed is never trusted.
 */

import { create } from 'zustand';
import { session } from './client';
import { arrive, fileSha256 } from './fileHash';
import { sessionCache } from './sessionCache';
import { heldFile, holdFile, noteTaken } from './sessionFiles';

export type ShareKind = 'level' | 'course' | 'layouts' | 'ranges' | 'cars' | 'catalog' | 'figure-pack' | 'model-pack' | 'other';

/** An item of the host's catalogue, as the host sees it. */
export interface CatalogEntry {
  path: string;
  kind: ShareKind;
  game: string;
  name: string;
  size: number;
  /** What sharing it sends in all: a level with its side files (textures, terrain, layouts), a pack with its folder. */
  total?: number;
  /** Made from a game's own models. */
  extracted: boolean;
  /** Its folder is a link in the catalogue folder: followed when the host agrees, to that place only. */
  linked?: boolean;
  /** Marked confidential (a confidential folder, a marker file, a word): shared only after a warned confirmation. */
  confidential: boolean;
  /** A pack shared in part: only these units, cars or figures (by the pack's ids), with the pack's own files; `total` is their size. */
  units?: string[];
}

/** A shared item, as members see it: never a path. */
export interface SharedItem {
  id: string;
  kind: ShareKind;
  game: string;
  name: string;
  size: number;
  files: number;
  manifest: string;
  /** Marked confidential by the host's machine: for people entitled to see it only. */
  confidential?: boolean;
  /** Some of a pack's units, cars or figures only: how many, of how many the pack has. */
  units?: number;
  of?: number;
}

export interface ShareIndex {
  available: boolean;
  items: CatalogEntry[];
  blocked: number;
  /** What is shared now; the host's list has each item's place in the catalogue folder. */
  shared: (SharedItem & { path?: string; unitIds?: string[] })[];
  /** The items (their places) the host agreed to share in this session; nothing else can be shared. */
  agreed?: string[];
}

/** A pack's units, cars or figures as the host picks from them (`/__heat3d/share/pack`): sizes in bytes. */
export interface PackListing {
  game: string;
  /** What every share of the pack takes: its index and its other own files. */
  base: number;
  total: number;
  files: number;
  units: { id: string; file: string; size: number; name?: string; names?: string[]; aliases?: string[]; domain?: string; type?: string; kind?: string }[];
}

interface Manifest {
  format: '3dheat-share';
  version: 1;
  kind: ShareKind;
  game: string;
  name: string;
  files: { path: string; hash: string; size: number }[];
}

/** The session server's origin (the page's own when it serves the page). */
export function base(): string {
  const s = session.serverUrl();
  return s ? new URL(s, location.href).origin : location.origin;
}

const HEX64 = /^[0-9a-f]{64}$/;

// ------------------------------------------------------------ the host

async function hostCall<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${base()}/__heat3d/share${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${session.hostToken()}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    let why = String(res.status);
    try {
      why = ((await res.json()) as { error?: string }).error ?? why;
    } catch {
      /* no reason given */
    }
    throw new Error(why);
  }
  return (res.status === 204 ? null : await res.json()) as T;
}

export const shareIndex = () => hostCall<ShareIndex>('');

/** The host's catalogue as last read, for the panel and the room (`room.ts`); null before the first read. */
export const useShareIndex = create<{ index: ShareIndex | null; at: number }>(() => ({ index: null, at: 0 }));

/** Reads the host's catalogue again (it lists what is shared too); kept in `useShareIndex`. */
export async function refreshShareIndex(): Promise<ShareIndex | null> {
  try {
    const index = await shareIndex();
    useShareIndex.setState({ index, at: Date.now() });
    return index;
  } catch {
    const index: ShareIndex = { available: false, items: [], blocked: 0, shared: [] };
    useShareIndex.setState({ index, at: Date.now() });
    return null;
  }
}

/** The items of these the host has not agreed to share in this session yet. */
export function notAgreed<T extends { path: string }>(items: T[], index: ShareIndex | null = useShareIndex.getState().index): T[] {
  const agreed = new Set(index?.agreed ?? []);
  return items.filter((i) => !agreed.has(i.path));
}

/** What an item sends in all, bytes. */
export const itemBytes = (it: CatalogEntry): number => it.total ?? it.size;

/**
 * The host publishes the loaded matches - `of`: as they were when it was asked - with a list of their files by hash,
 * for members to fetch, and says so in the session (`dataShare.ts`).
 */
export async function publishData(of?: ReturnType<typeof import('./dataRefs').loadedData>): Promise<boolean> {
  const { publishLoadedData } = await import('./dataShare');
  return publishLoadedData(of);
}
/** The host ticked that it holds the rights to these items and wants to share them in this session (`ui/session/ShareAgreement.tsx`). */
export const agreeShare = (paths: string[]) => hostCall<{ agreed: string[]; refused: string[] }>('/agree', { paths, rights: true });
/** The host takes that back for every item: the server stops serving them at once. */
export const withdrawShare = () => hostCall<null>('/withdraw', {});
/** Shares an item the host agreed to share (the server refuses any other). */
export const shareItem = (path: string, confidentialOk = false, units?: string[]) =>
  hostCall<{ item: SharedItem }>('', { path, confidential_ok: confidentialOk, ...(units?.length ? { units } : {}) });
/** A pack's units, cars or figures with their sizes (the host's own catalogue folder). */
export const packListing = (path: string) => hostCall<PackListing>('/pack', { path });
export const unshare = (id: string) => hostCall<null>('/stop', { id });

// ------------------------------------------------------------ a member

export async function sharedItems(): Promise<SharedItem[]> {
  return (await sharedNow()) ?? [];
}

/** What the host shares now; null when the server gave no answer (which says nothing about what is shared). */
export async function sharedNow(): Promise<SharedItem[] | null> {
  const res = await fetch(`${base()}/api/shared`, { headers: { Authorization: `Bearer ${session.token()}` } }).catch(() => null);
  if (!res?.ok) return null;
  const j = (await res.json()) as { items?: SharedItem[] };
  return (j.items ?? []).filter((i) => HEX64.test(i.manifest));
}

/** Where an earlier version kept hosts' recordings: read, never written or cleared. */
const OLD_CACHE = 'heat3d-data-v1';
export const cacheKey = (hash: string) => `https://heat3d.invalid/a/${hash}`;

/** A file from this browser's cache, when it is there and still that hash. */
export async function fromCache(hash: string): Promise<Blob | null> {
  try {
    const c = await sessionCache();
    const file = await (await c?.match(cacheKey(hash)))?.blob();
    if (file && (await fileSha256(file)) === hash) return file;
    if (file) await c!.delete(cacheKey(hash));
    const old = await (await inOld(hash))?.blob();
    if (old && (await fileSha256(old)) === hash) return old;
  } catch {
    /* no cache in this browser (private window): fetched again */
  }
  return null;
}

async function inOld(hash: string): Promise<Response | undefined> {
  return typeof caches !== 'undefined' && (await caches.has(OLD_CACHE)) ? (await caches.open(OLD_CACHE)).match(cacheKey(hash)) : undefined;
}

async function toCache(hash: string, file: Blob): Promise<void> {
  try {
    await (await sessionCache())?.put(cacheKey(hash), new Response(file, { headers: { 'content-type': 'application/octet-stream' } }));
  } catch {
    /* full or not allowed: it still loads this time */
  }
}

/** One file by its hash: from the cache when it is there and still that hash, else from the host; checked either way. */
export async function fetchVerified(hash: string): Promise<Blob> {
  if (!HEX64.test(hash)) throw new Error('hash');
  const cached = await fromCache(hash);
  if (cached) return cached;
  const res = await fetch(`${base()}/a/${hash}`, { headers: { Authorization: `Bearer ${session.token()}` }, cache: 'no-store' });
  if (!res.ok) throw new Error(String(res.status));
  const got = await arrive(res);
  if (got.hash !== hash) throw new Error('hash');
  await toCache(hash, got.file);
  return got.file;
}

/** One file of a shared map or model by its hash: held already, else from the host, checked, and held from now on. */
async function fetchAsset(hash: string): Promise<Blob> {
  if (!HEX64.test(hash)) throw new Error('hash');
  const here = heldFile(hash);
  if (here) return here;
  // Not kept by the browser either: it is let go when the host stops sharing it.
  const res = await fetch(`${base()}/a/${hash}`, { headers: { Authorization: `Bearer ${session.token()}` }, cache: 'no-store' });
  if (!res.ok) throw new Error(String(res.status));
  const got = await arrive(res);
  if (got.hash !== hash) throw new Error('hash');
  holdFile(hash, got.file);
  return got.file;
}

/** Whether every file of a shared map or model is held here already: loading it then fetches nothing. */
export function isHeld(item: SharedItem): Promise<boolean> {
  return allThere(item, async (h) => heldFile(h), async (h) => !!heldFile(h));
}

/** Whether every file of the host's data is in this browser's cache already (its list checked by hash). */
export async function inCache(item: SharedItem): Promise<boolean> {
  if (typeof caches === 'undefined') return false;
  return allThere(item, fromCache, async (h) => !!((await (await sessionCache())?.match(cacheKey(h))) ?? (await inOld(h))));
}

async function allThere(item: SharedItem, read: (hash: string) => Promise<Blob | null>, has: (hash: string) => Promise<boolean>): Promise<boolean> {
  try {
    const m = await read(item.manifest);
    if (!m) return false;
    const man = JSON.parse(await m.text()) as Manifest;
    if (!Array.isArray(man.files)) return false;
    for (const f of man.files) if (!HEX64.test(f.hash) || !(await has(f.hash))) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * The host's published data by its hash, checked, then loaded in the data
 * panel: every file of the host's matches (`dataShare.ts`), or the one file a
 * server started with `--publish` names.
 */
export async function loadHostData(d: { name: string; hash: string }, onProgress?: (p: import('./dataShare').DataProgress) => void): Promise<void> {
  const { loadPublishedData } = await import('./dataShare');
  await loadPublishedData(d, onProgress);
}

/** A shared item's files, each checked: its manifest first, then every file it names. */
export async function fetchShared(item: SharedItem, onProgress?: (done: number, all: number) => void, own = false): Promise<{ manifest: Manifest; files: File[] }> {
  const m = JSON.parse(await (await fetchAsset(item.manifest)).text()) as Manifest;
  if (m.format !== '3dheat-share' || !Array.isArray(m.files)) throw new Error('manifest');
  // Noted before the first file comes: a share that ends half way leaves nothing behind.
  if (!own) noteTaken(item.manifest, m, m.files.map((f) => f.hash));
  const files: File[] = [];
  for (const [i, f] of m.files.entries()) {
    if (!HEX64.test(f.hash) || typeof f.path !== 'string') throw new Error('manifest');
    const held = await fetchAsset(f.hash);
    // The name only: a pack's folders stay in the file's relative path, never a path of the host's.
    const leaf = f.path.split('/').pop() || 'file';
    const file = new File([held], leaf);
    // Its place in the item (a pack's `units/t_80ud.glb`), under the item only.
    Object.defineProperty(file, 'sharedPath', { value: f.path.split('\\').join('/').replace(/^\/+/, '') });
    Object.defineProperty(file, 'sharedHash', { value: f.hash });
    files.push(file);
    onProgress?.(i + 1, m.files.length);
  }
  return { manifest: m, files };
}

/** A shared file's place in its item (`units/t_80ud.glb`), or its name. */
export function sharedPath(f: File): string {
  return (f as File & { sharedPath?: string }).sharedPath ?? f.name;
}

/** A shared file's SHA-256, as its manifest named it and it was checked against. */
export function sharedHash(f: File): string | undefined {
  return (f as File & { sharedHash?: string }).sharedHash;
}

/**
 * Loads a shared item where it belongs, by itself: a level as the level (its
 * layouts, its tiled terrain when it has one), a
 * unit catalogue, a model or figure pack into the figures and a game's cars into
 * the race replay (`sharedPacks.ts`). Nothing is written to this computer:
 * it is all let go when the host stops sharing it or the session ends
 * (`sessionFiles.ts` `dropTaken`), except on the host's own page (`own`),
 * whose files they are.
 */
export async function loadShared(item: SharedItem, onProgress?: (done: number, all: number) => void, own = false): Promise<'level' | 'pack' | 'kept'> {
  const { manifest, files } = await fetchShared(item, onProgress, own);
  // Again once it is in place: stopped meanwhile, it was let go of too early, and goes with the next look at the room.
  const note = () => !own && noteTaken(item.manifest, manifest, manifest.files.map((f) => f.hash));
  if (manifest.kind === 'level' || manifest.kind === 'course') {
    const { loadSharedLevel } = await import('./sharedLevel');
    const done = await loadSharedLevel(manifest.name, files, item.manifest);
    note();
    if (done) return 'level';
  }
  if (manifest.kind === 'catalog' || manifest.kind === 'model-pack' || manifest.kind === 'cars' || manifest.kind === 'figure-pack') {
    const { installSharedPack } = await import('./sharedPacks');
    const done = await installSharedPack(manifest.kind, manifest.game, files);
    note();
    if (done) return 'pack';
  }
  return 'kept';
}
