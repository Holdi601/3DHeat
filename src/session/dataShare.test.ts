import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PickedFile } from '../data/filePick';
import { loadedData, noteDataFiles, useDataHandoff } from './dataRefs';
import { dataKey, dataName, loadPublishedData, publishLoadedData, readDataManifest, safePath, type DataProgress } from './dataShare';
import { hostRoom } from './room';
import { useSessionStore } from './store';

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

/** A synthetic match file of `n` bytes, the same bytes for the same seed. */
function bytes(n: number, seed: number): Uint8Array {
  const out = new Uint8Array(n);
  let x = seed * 2654435761;
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) >>> 0;
    out[i] = x >>> 24;
  }
  return out;
}

/** N synthetic matches in a folder, as a folder pick gives them. */
function pick(n: number): PickedFile[] {
  return Array.from({ length: n }, (_, i) => {
    const file = new File([bytes(20_000 + i * 997, i + 1) as BlobPart], `match-${String(i + 1).padStart(2, '0')}.3dheat`);
    return { file, relativePath: `wt-matches/${file.name}` };
  });
}

/**
 * The session server's publish and fetch, in memory: files kept by their
 * SHA-256, Range requests answered; `dropEvery` cuts a response's body after
 * that many bytes (a connection that drops), each file once.
 */
function fakeServer(dropAfter = 0) {
  const store = new Map<string, Uint8Array>();
  const dropped = new Set<string>();
  let fetches = 0;
  let ranges = 0;
  const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname === '/api/publish' && init?.method === 'POST') {
      const body = new Uint8Array(await new Response(init.body as BodyInit).arrayBuffer());
      const hash = sha(body);
      store.set(hash, body);
      return new Response(JSON.stringify({ hash, size: body.length }), { status: 200 });
    }
    const m = /^\/a\/([0-9a-f]{64})$/.exec(url.pathname);
    if (m) {
      const data = store.get(m[1]);
      if (!data) return new Response(null, { status: 404 });
      if (init?.method === 'HEAD') return new Response(null, { status: 200 });
      fetches++;
      const range = new Headers(init?.headers).get('Range');
      const from = range ? Number(/bytes=(\d+)-/.exec(range)![1]) : 0;
      if (range) ranges++;
      const part = data.subarray(from);
      // The first big download of each file: its connection drops half way.
      const cut = dropAfter && part.length > dropAfter && !dropped.has(m[1]) ? dropAfter : 0;
      if (cut) dropped.add(m[1]);
      let sent = false;
      const body = new ReadableStream<Uint8Array>({
        pull(c) {
          if (!sent) {
            sent = true;
            c.enqueue(part.slice(0, cut || part.length));
            if (!cut) c.close();
            return;
          }
          // The bytes before the drop arrived; then the connection is gone.
          c.error(new TypeError('network error'));
        },
      });
      return new Response(body, { status: range ? 206 : 200 });
    }
    return new Response(null, { status: 404 });
  });
  return { store, fetchFn, stats: () => ({ fetches, ranges, dropped: dropped.size }) };
}

describe('what a pick is', () => {
  it('is the same pick whatever the order, a different one with another file', () => {
    const p = pick(3);
    expect(dataKey(p)).toBe(dataKey([...p].reverse()));
    expect(dataKey(p)).not.toBe(dataKey(p.slice(0, 2)));
  });

  it('is named by its file, else its folder', () => {
    const p = pick(3);
    expect(dataName(p.slice(0, 1))).toBe('match-01.3dheat');
    expect(dataName(p)).toBe('wt-matches');
    expect(dataName(p.map((x) => ({ file: x.file, relativePath: x.file.name })))).toBe('match-01.3dheat');
  });

  it('keeps a place inside the pick only', () => {
    expect(safePath('../../etc/passwd', 'x')).toBe('etc/passwd');
    expect(safePath('C:\\Users\\a\\m.3dheat', 'x')).toBe('Users/a/m.3dheat');
    expect(safePath('/', 'x')).toBe('x');
  });

  it('reads a list of files, and tells a single data file from it', () => {
    const list = { format: '3dheat-share', version: 1, kind: 'data', name: 'n', files: [{ path: 'a/b.3dheat', hash: 'a'.repeat(64), size: 3 }] };
    const enc = (o: unknown) => new TextEncoder().encode(JSON.stringify(o)).buffer as ArrayBuffer;
    expect(readDataManifest(enc(list))?.files).toEqual(list.files);
    expect(readDataManifest(enc({ ...list, files: [{ path: 'x', hash: 'nothex', size: 1 }] }))).toBeNull();
    expect(readDataManifest(enc({ ...list, kind: 'level' }))).toBeNull();
    expect(readDataManifest(bytes(100, 3).buffer as ArrayBuffer)).toBeNull();
    expect(readDataManifest(new TextEncoder().encode('{not json').buffer as ArrayBuffer)).toBeNull();
  });
});

describe('sharing many matches', () => {
  beforeEach(() => {
    vi.stubGlobal('location', { origin: 'http://session.test', href: 'http://session.test/' });
    useSessionStore.setState({ state: 'joined', info: null, members: [] });
    useDataHandoff.setState({ files: null, picked: null, nonce: 0, load: false });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    noteDataFiles([]);
  });

  it('the host publishes every file of its pick, and the room offers all of them', async () => {
    const server = fakeServer();
    vi.stubGlobal('fetch', server.fetchFn);
    const p = pick(47);
    noteDataFiles(p.map((x) => x.file), p);
    expect(loadedData().picked).toHaveLength(47);
    const need = hostRoom().needs.find((n) => n.kind === 'data')!;
    expect(need).toMatchObject({ name: 'wt-matches', files: 47, size: p.reduce((n, x) => n + x.file.size, 0) });
    expect(await publishLoadedData()).toBe(true);
    // 47 files and their list.
    expect(server.store.size).toBe(48);
    const ds = [...server.store.entries()].find(([, b]) => b[0] === 0x7b)!;
    const manifest = readDataManifest(ds[1].slice().buffer as ArrayBuffer)!;
    expect(manifest.files).toHaveLength(47);
    expect(manifest.files.map((f) => f.path)).toEqual(p.map((x) => x.relativePath));
    // The session says the list is published: the room offers the whole pick.
    useSessionStore.setState({ info: { name: '', waitingRoom: false, passwordSet: false, tls: false, exposed: false, maxClients: 8, dataset: { name: need.name, hash: ds[0], size: need.size, levelName: '', levelHash: '', published: true } } });
    const offer = hostRoom().offers.find((o) => o.kind === 'data');
    expect(offer).toMatchObject({ need: need.id, files: 47, manifest: ds[0] });
  });

  it('new data loaded after a publish: no offer until it is published (the old list never answers the new need)', async () => {
    const server = fakeServer();
    vi.stubGlobal('fetch', server.fetchFn);
    const first = pick(2);
    noteDataFiles(first.map((x) => x.file), first);
    await publishLoadedData();
    const list = [...server.store.entries()].find(([, b]) => b[0] === 0x7b)![0];
    const need = hostRoom().needs.find((n) => n.kind === 'data')!;
    useSessionStore.setState({ info: { name: '', waitingRoom: false, passwordSet: false, tls: false, exposed: false, maxClients: 8, dataset: { name: need.name, hash: list, size: need.size, levelName: '', levelHash: '', published: true } } });
    expect(hostRoom().offers.find((o) => o.kind === 'data')).toMatchObject({ need: need.id, manifest: list });
    // Another match loaded: its need is new, and the first pick's list is not offered for it.
    const second = pick(3).slice(2);
    noteDataFiles(second.map((x) => x.file), second);
    const room = hostRoom();
    expect(room.needs.find((n) => n.kind === 'data')!.id).not.toBe(need.id);
    expect(room.offers.find((o) => o.kind === 'data')).toBeUndefined();
  });

  it('a member fetches every file, goes on after dropped connections, and gets the same pick', async () => {
    const server = fakeServer(6_000);
    vi.stubGlobal('fetch', server.fetchFn);
    const p = pick(12);
    noteDataFiles(p.map((x) => x.file), p);
    await publishLoadedData();
    const list = [...server.store.entries()].find(([, b]) => b[0] === 0x7b)![0];
    const hostKey = dataKey(p);
    // The member's side: nothing loaded.
    noteDataFiles([]);
    const seen: DataProgress[] = [];
    await loadPublishedData({ name: 'wt-matches', hash: list }, (x) => seen.push(x));
    const handed = useDataHandoff.getState();
    expect(handed.load).toBe(true);
    expect(handed.picked).toHaveLength(12);
    expect(handed.picked!.map((x) => x.relativePath)).toEqual(p.map((x) => x.relativePath));
    for (const [i, x] of handed.picked!.entries()) expect(sha(new Uint8Array(await x.file.arrayBuffer()))).toBe(sha(new Uint8Array(await p[i].file.arrayBuffer())));
    expect(dataKey(handed.picked!)).toBe(hostKey);
    // Every file's connection dropped once, and each went on from where it stopped.
    expect(server.stats().dropped).toBe(12);
    expect(server.stats().ranges).toBe(12);
    expect(seen.some((s) => s.retrying)).toBe(true);
    const end = seen[seen.length - 1];
    expect(end).toMatchObject({ done: 12, all: 12, bytes: end.total });
  });

  it('a file that is not what its list says stops the download, and nothing more is shown', async () => {
    const server = fakeServer();
    vi.stubGlobal('fetch', server.fetchFn);
    const p = pick(6);
    noteDataFiles(p.map((x) => x.file), p);
    await publishLoadedData();
    const list = [...server.store.entries()].find(([, b]) => b[0] === 0x7b)![0];
    // One stored file changed under its hash.
    const [victim, data] = [...server.store.entries()].find(([, b]) => b[0] !== 0x7b)!;
    const bad = data.slice();
    bad[10] ^= 0xff;
    server.store.set(victim, bad);
    noteDataFiles([]);
    const nonce = useDataHandoff.getState().nonce;
    const seen: DataProgress[] = [];
    await expect(loadPublishedData({ name: 'x', hash: list }, (x) => seen.push(x))).rejects.toThrow('hash');
    const after = seen.length;
    await new Promise((r) => setTimeout(r, 50));
    expect(seen.length).toBe(after);
    // Nothing handed to the data panel.
    expect(useDataHandoff.getState().nonce).toBe(nonce);
  });

  it('a server started with one file still hands that file over', async () => {
    const server = fakeServer();
    vi.stubGlobal('fetch', server.fetchFn);
    const one = bytes(5000, 9);
    const hash = sha(one);
    server.store.set(hash, one);
    await loadPublishedData({ name: 'tanks.parquet', hash });
    const handed = useDataHandoff.getState();
    expect(handed.files?.map((f) => f.name)).toEqual(['tanks.parquet']);
  });
});
