/**
 * The host's loaded data, shared with the session: every file of the host's
 * pick (each match's container, the match documents and layouts beside
 * them), not just the first.
 *
 * The host uploads each file to its session server (kept there by its
 * SHA-256, `/api/publish`), then a small list of them - name, place in the
 * pick, size and hash of each - published the same way; the session's data
 * names that list's hash. A member fetches the list, then every file by its
 * hash, a few at a time, checks each hash, and hands the whole pick to the
 * data panel, which loads it as if picked there: the same matches, the same
 * match list as the host's.
 *
 * A dropped connection does not start it over: a file goes on from the byte
 * it stopped at (a Range request), files done are kept in this browser's
 * cache by hash, and the download waits for the connection to come back.
 */

import { create } from 'zustand';
import type { PickedFile } from '../data/filePick';
import { linkId, type Link } from '../samematch/links';
import { base, CACHE, cacheKey, fetchVerified, sha256Hex } from './assets';
import { session } from './client';
import { handData, handPicked, loadedData } from './dataRefs';
import { useSessionStore } from './store';

const HEX64 = /^[0-9a-f]{64}$/;

export interface DataManifestFile {
  /** Its place in the pick (`matches/a.3dheat`), never a path of the host's machine above the pick. */
  path: string;
  hash: string;
  size: number;
}

export interface DataManifest {
  format: '3dheat-share';
  version: 1;
  /** The host's pick, or its loaded laps (`lapShare.ts`). */
  kind: 'data' | 'laps';
  name: string;
  files: DataManifestFile[];
  /** Recordings among them the host shows as one match (docs/same-match.md). */
  merges?: Link[];
}

/** How far a share or a download is: files and bytes. */
export interface DataProgress {
  done: number;
  all: number;
  bytes: number;
  total: number;
  /** The connection dropped: waiting for it to come back, then going on where it stopped. */
  retrying?: boolean;
}

// ------------------------------------------------------------ both sides

type Named = { file: { name: string; size: number }; relativePath?: string };

/**
 * What a pick is, by its files' names and sizes: the same on every machine that has the same files, and shows the same
 * recordings of them as one match.
 */
export function dataKey(picked: readonly Named[], links: readonly Link[] = []): string {
  const files = picked.map((p) => `${p.file.name}|${p.file.size}`).sort();
  const as = links.map((l) => `=${linkId(l.keys)}${l.hand ? JSON.stringify(Object.entries(l.hand).sort()) : ''}`).sort();
  return [...files, ...as].join('\n');
}

/** The links of a list, of whoever wrote it: at most so many, each a few keys and seconds. */
function readLinks(v: unknown): Link[] {
  if (!Array.isArray(v)) return [];
  return v.slice(0, 5000).flatMap((l: Partial<Link> | null) => {
    const keys = Array.isArray(l?.keys) ? l.keys.filter((k): k is string => typeof k === 'string' && k.length > 0 && k.length <= 400) : [];
    if (keys.length < 2 || keys.length > 16) return [];
    const hand = l!.hand && typeof l!.hand === 'object' ? Object.fromEntries(Object.entries(l!.hand).filter(([k, s]) => keys.includes(k) && Number.isFinite(s))) : {};
    return [{ keys, ...(Object.keys(hand).length ? { hand } : {}) }];
  });
}

/** A pick's name for people: its one file, else the folder its files are in, else its first file. */
export function dataName(picked: readonly Named[]): string {
  if (!picked.length) return '';
  if (picked.length === 1) return picked[0].file.name;
  const dirs = picked.map((p) => (p.relativePath ?? p.file.name).split('/').slice(0, -1));
  let common = dirs[0];
  for (const d of dirs.slice(1)) {
    let i = 0;
    while (i < common.length && i < d.length && common[i] === d[i]) i++;
    common = common.slice(0, i);
  }
  return common[common.length - 1] || picked[0].file.name;
}

/** A place in a pick as a member may use it: forward slashes, no root, no `..`, no drive. */
export function safePath(p: string, fallback: string): string {
  const parts = p
    .split(/[\\/]+/)
    .filter((x) => x && x !== '.' && x !== '..' && !/^[a-z]:$/i.test(x))
    .map((x) => x.replace(/[\u0000-\u001f<>:"|?*]/g, '_'));
  return parts.join('/') || fallback;
}

/** The list of a host's data, or null when `buf` is not one (a single file a server was started with). */
export function readDataManifest(buf: ArrayBuffer, kind: DataManifest['kind'] = 'data'): DataManifest | null {
  if (buf.byteLength > 16 << 20 || buf.byteLength < 2) return null;
  const head = new Uint8Array(buf, 0, 1)[0];
  if (head !== 0x7b) return null;
  let o: Partial<DataManifest>;
  try {
    o = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buf)) as Partial<DataManifest>;
  } catch {
    return null;
  }
  if (!o || o.format !== '3dheat-share' || o.kind !== kind || !Array.isArray(o.files) || !o.files.length) return null;
  const files: DataManifestFile[] = [];
  for (const f of o.files) {
    if (!f || typeof f.hash !== 'string' || !HEX64.test(f.hash) || typeof f.size !== 'number' || !(f.size >= 0) || typeof f.path !== 'string') return null;
    files.push({ path: safePath(f.path, `file-${files.length + 1}`), hash: f.hash, size: Math.floor(f.size) });
  }
  const merges = readLinks(o.merges);
  return { format: '3dheat-share', version: 1, kind, name: typeof o.name === 'string' ? o.name.slice(0, 200) : '', files, ...(merges.length ? { merges } : {}) };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Runs `work` over `items`, `n` at a time. */
export async function pool<T>(items: readonly T[], n: number, work: (item: T, i: number) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      for (;;) {
        const i = next++;
        if (i >= items.length) return;
        await work(items[i], i);
      }
    }),
  );
}

// ------------------------------------------------------------ the host

/** The host's share of its data while it runs (the panel and the host's question show it). */
export const usePublishProgress = create<{ progress: DataProgress | null }>(() => ({ progress: null }));

/** What the host published last: the pick it is (`dataKey`) and the list's hash. */
let last: { key: string; /** The files alone, whatever is shown as one. */ plain: string; manifest: string; files: number; size: number; name: string } | null = null;

export function publishedData(): typeof last {
  return last;
}

/** Files uploaded already, by the server they went to: not sent again while that server still has them. */
const uploaded = new WeakMap<File, { server: string; hash: string; size: number }>();

export async function stillThere(hash: string): Promise<boolean> {
  try {
    const res = await fetch(`${base()}/a/${hash}`, { method: 'HEAD', headers: { Authorization: `Bearer ${session.token()}` } });
    return res.ok;
  } catch {
    return false;
  }
}

async function upload(body: Blob, name: string): Promise<{ hash: string; size: number }> {
  for (let attempt = 0; ; attempt++) {
    let status = 0;
    try {
      const res = await fetch(`${base()}/api/publish?name=${encodeURIComponent(name)}`, { method: 'POST', headers: { Authorization: `Bearer ${session.hostToken()}` }, body });
      status = res.status;
      if (res.ok) return (await res.json()) as { hash: string; size: number };
    } catch {
      /* the connection to the server dropped: tried again */
    }
    // Busy (two uploads run at once on the server) or dropped: again; refused: not.
    const again = status === 0 || status === 429 || status >= 500;
    if (!again || attempt >= (status === 429 ? 120 : 4)) throw new Error(String(status || 'network'));
    await wait(status === 429 ? 250 : 1000 * (attempt + 1));
  }
}

/** The host publishes one blob by its hash (a live session's snapshot, `liveFeed.ts`; a part of its laps, `lapShare.ts`). */
export function publishBlob(body: Blob, name: string): Promise<{ hash: string; size: number }> {
  return upload(body, name);
}

/**
 * The host publishes the loaded data: every file of the pick (two at a time),
 * then their list; the session's data names the list. False when nothing is loaded.
 */
export async function publishLoadedData(): Promise<boolean> {
  const { picked, links } = loadedData();
  if (!picked.length) return false;
  const server = base();
  const total = picked.reduce((n, p) => n + p.file.size, 0);
  const progress: DataProgress = { done: 0, all: picked.length, bytes: 0, total };
  const show = () => usePublishProgress.setState({ progress: { ...progress } });
  show();
  try {
    const files: DataManifestFile[] = new Array(picked.length);
    const used = new Set<string>();
    await pool(picked, 2, async (p, i) => {
      const had = uploaded.get(p.file);
      let got = had && had.server === server && (await stillThere(had.hash)) ? had : null;
      if (!got) {
        const r = await upload(p.file, p.file.name);
        got = { server, hash: r.hash, size: r.size };
        uploaded.set(p.file, got);
      }
      // Two files of the same place (picked twice): the second keeps its own name.
      let path = safePath(p.relativePath || p.file.name, p.file.name);
      while (used.has(path)) path = `${i}-${path}`;
      used.add(path);
      files[i] = { path, hash: got.hash, size: got.size };
      progress.done++;
      progress.bytes += p.file.size;
      show();
    });
    const name = dataName(picked);
    const manifest: DataManifest = { format: '3dheat-share', version: 1, kind: 'data', name, files, ...(links.length ? { merges: links } : {}) };
    const m = await upload(new Blob([JSON.stringify(manifest)], { type: 'application/json' }), 'shared-data-list');
    last = { key: dataKey(picked, links), plain: dataKey(picked), manifest: m.hash, files: files.length, size: total, name };
    session.dataset({ name, hash: m.hash, size: total, published: true });
    return true;
  } finally {
    usePublishProgress.setState({ progress: null });
  }
}

/**
 * The files shared already, now shown another way (two recordings as one match, or apart again): only the list goes up
 * anew, so the members follow without being asked and nothing is sent twice.
 */
export async function shareRegrouped(): Promise<void> {
  const { picked, links } = loadedData();
  if (!last || !picked.length || last.plain !== dataKey(picked) || last.key === dataKey(picked, links)) return;
  if (useSessionStore.getState().info?.dataset?.hash !== last.manifest) return;
  await publishLoadedData().catch(() => false);
}

// ------------------------------------------------------------ a member

/** A file from this browser's cache, when it is there and still that hash. */
async function cachedBlob(hash: string): Promise<Blob | null> {
  if (typeof caches === 'undefined') return null;
  try {
    const c = await caches.open(CACHE);
    const hit = await c.match(cacheKey(hash));
    if (!hit) return null;
    const blob = await hit.blob();
    if ((await sha256Hex(await blob.arrayBuffer())) === hash) return blob;
    await c.delete(cacheKey(hash));
  } catch {
    /* no cache in this browser (a private window): fetched again */
  }
  return null;
}

/** Keeps a checked file in the cache; the cache's copy is handed on (kept on disk rather than in memory). */
async function keep(hash: string, blob: Blob): Promise<Blob> {
  if (typeof caches === 'undefined') return blob;
  try {
    const c = await caches.open(CACHE);
    await c.put(cacheKey(hash), new Response(blob, { headers: { 'content-type': 'application/octet-stream' } }));
    return (await (await c.match(cacheKey(hash)))?.blob()) ?? blob;
  } catch {
    return blob;
  }
}

/** Without a byte for this long, a download gives up (the host left, the network is gone for good). */
const STALL_MS = 5 * 60_000;

class Refused extends Error {}

/**
 * One file by its hash: from the cache, else from the host in pieces, going
 * on from the byte it stopped at whenever the connection drops; checked
 * against its hash before it is used.
 */
export async function fetchResumable(hash: string, size: number, onBytes: (n: number) => void, onRetry: (on: boolean) => void, signal?: AbortSignal): Promise<Blob> {
  if (!HEX64.test(hash)) throw new Error('hash');
  const cached = await cachedBlob(hash);
  if (cached) {
    onBytes(cached.size);
    return cached;
  }
  const parts: Blob[] = [];
  let got = 0;
  let restarted = false;
  let lastByte = Date.now();
  let backoff = 500;
  for (;;) {
    let chunks: Uint8Array[] = [];
    let held = 0;
    const flush = () => {
      if (chunks.length) parts.push(new Blob(chunks as BlobPart[]));
      chunks = [];
      held = 0;
    };
    try {
      const st = useSessionStore.getState().state;
      if (st === 'off' || st === 'closed') throw new Refused('left');
      if (signal?.aborted) throw new Refused('stopped');
      const res = await fetch(`${base()}/a/${hash}`, { headers: { Authorization: `Bearer ${session.token()}`, ...(got ? { Range: `bytes=${got}-` } : {}) }, signal });
      if (res.status === 403 || res.status === 404 || res.status === 416) throw new Refused(String(res.status));
      if (!res.ok || !res.body) throw new Error(String(res.status));
      if (got && res.status !== 206) {
        // The whole file again (the range was not honoured): from the start.
        onBytes(-got);
        parts.length = 0;
        got = 0;
      }
      onRetry(false);
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        held += value.length;
        got += value.length;
        onBytes(value.length);
        lastByte = Date.now();
        backoff = 500;
        if (held >= 8 << 20) flush();
      }
      flush();
      if (got < size) throw new Error('short');
      const blob = new Blob(parts);
      if ((await sha256Hex(await blob.arrayBuffer())) !== hash) {
        // Pieces that do not fit together (the file changed under a resume): once more from the start.
        if (restarted) throw new Refused('hash');
        restarted = true;
        onBytes(-got);
        parts.length = 0;
        got = 0;
        continue;
      }
      return await keep(hash, blob);
    } catch (e) {
      // What arrived before the drop is kept: the next request asks for the rest.
      flush();
      if (e instanceof Refused) throw e;
      if (signal?.aborted) throw new Refused('stopped');
      if (Date.now() - lastByte > STALL_MS) throw e;
      onRetry(true);
      await wait(backoff);
      backoff = Math.min(10_000, backoff * 2);
    }
  }
}

/**
 * The host's published data: its list, then every file of it (three at a
 * time), each checked, handed to the data panel to load as the host's pick.
 * A server started with one file (`--publish`) names that file: loaded alone.
 */
export async function loadPublishedData(d: { name: string; hash: string }, onProgress?: (p: DataProgress) => void): Promise<void> {
  const head = await fetchVerified(d.hash);
  const manifest = readDataManifest(head);
  if (!manifest) {
    handData([new File([head], d.name)], true);
    return;
  }
  const mine = await ownCopies(manifest.files);
  const blobs = await fetchFiles(manifest.files, onProgress, mine);
  const out = blobs.map((blob, i): PickedFile => {
    const path = manifest.files[i].path;
    return { file: new File([blob], path.split('/').pop() || `file-${i + 1}`), relativePath: path };
  });
  handPicked(out, true, manifest.merges ?? []);
}

/** Of a list's files, those loaded here already (this member's own recording among them): not fetched. By place in the list. */
async function ownCopies(files: readonly DataManifestFile[]): Promise<Map<number, Blob>> {
  const out = new Map<number, Blob>();
  const have = loadedData().picked;
  for (const [i, f] of files.entries()) {
    const p = have.find((x) => x.file.size === f.size && x.file.name === f.path.split('/').pop());
    // Read whole to be sure it is the same: not worth it for a huge one.
    if (p && f.size <= 512 << 20 && (await p.file.arrayBuffer().then(sha256Hex).catch(() => '')) === f.hash) out.set(i, p.file);
  }
  return out;
}

/** Every file of a list, three at a time, each going on after a drop and checked; in the list's order. */
export async function fetchFiles(files: readonly { hash: string; size: number }[], onProgress?: (p: DataProgress) => void, have: ReadonlyMap<number, Blob> = new Map()): Promise<Blob[]> {
  const total = files.reduce((n, f) => n + f.size, 0);
  const progress: DataProgress = { done: 0, all: files.length, bytes: 0, total };
  let lastShown = 0;
  const show = (force = false) => {
    const now = Date.now();
    if (!force && now - lastShown < 150) return;
    lastShown = now;
    onProgress?.({ ...progress });
  };
  show(true);
  let dropped = 0;
  const out: Blob[] = new Array(files.length);
  // One file that cannot be had stops the others: nothing more is fetched or shown.
  const stop = new AbortController();
  await pool(files, 3, async (f, i) => {
    if (stop.signal.aborted) return;
    const here = have.get(i);
    if (here) {
      out[i] = here;
      progress.done++;
      progress.bytes += f.size;
      show(true);
      return;
    }
    let mine = false;
    const blob = await fetchResumable(
      f.hash,
      f.size,
      (n) => {
        progress.bytes += n;
        if (!stop.signal.aborted) show();
      },
      (on) => {
        if (on === mine || stop.signal.aborted) return;
        mine = on;
        dropped += on ? 1 : -1;
        progress.retrying = dropped > 0;
        show(true);
      },
      stop.signal,
    ).catch((e: unknown) => {
      stop.abort();
      throw e;
    });
    if (mine) {
      dropped--;
      progress.retrying = dropped > 0;
    }
    out[i] = blob;
    progress.done++;
    if (!stop.signal.aborted) show(true);
  });
  return out;
}
