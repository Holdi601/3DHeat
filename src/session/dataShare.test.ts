import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as container from '../data/container';
import type { PickedFile } from '../data/filePick';
import { loadedData, noteDataFiles, ofMatches, useDataHandoff } from './dataRefs';
import { dataKey, dataName, loadPublishedData, publishLoadedData, readDataManifest, safePath, saidYesTo, sharedPlaces, shareRegrouped, type DataProgress } from './dataShare';
import { hostRoom, needName } from './room';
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

  it('is named by a file of it, never by a folder', () => {
    const p = pick(3);
    expect(dataName(p.slice(0, 1))).toBe('match-01.3dheat');
    expect(dataName(p)).toBe('match-01.3dheat');
  });

  it('says no folder of where its files lie; files of the same name in several are told apart by a number', () => {
    const f = (path: string) => ({ file: new File(['x'], path.split('/').pop()!), relativePath: path });
    expect(sharedPlaces([f('mine/a.parquet'), f('mine/more/b.parquet')])).toEqual(['a.parquet', 'b.parquet']);
    const two = [f('mine/one/movement.parquet'), f('mine/one/movement.match.json'), f('mine/two/Movement.parquet'), f('mine/one/movement.parquet')];
    expect(sharedPlaces(two)).toEqual(['1/movement.parquet', '1/movement.match.json', '2/Movement.parquet', '1/2-movement.parquet']);
  });

  it('of a container with several tables, only the loaded ones go', () => {
    const c = new File(['whole'], 'm.3dheat');
    const [a, b] = [new File(['a'], 'm.parquet'), new File(['b'], 'second.parquet')];
    vi.spyOn(container, 'containerOf').mockImplementation((t) => (t === a || t === b ? ({ file: c, tables: [a, b] } as never) : null));
    const source = [{ file: c, relativePath: 'mine/m.3dheat' }];
    expect(ofMatches(source, [a, b])).toEqual(source);
    expect(ofMatches(source, [b])).toEqual([{ file: b, relativePath: 'mine/second.parquet' }]);
    expect(ofMatches(source, [])).toEqual([]);
    vi.restoreAllMocks();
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
    useSessionStore.setState({ state: 'joined', role: 'host', info: null, members: [] });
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
    expect(need).toMatchObject({ name: '', files: 47, size: p.reduce((n, x) => n + x.file.size, 0) });
    expect(needName(need)).toBe('match-01.3dheat');
    expect(await publishLoadedData()).toBe(true);
    // 47 files and their list.
    expect(server.store.size).toBe(48);
    const ds = [...server.store.entries()].find(([, b]) => b[0] === 0x7b)!;
    const manifest = readDataManifest(ds[1].slice().buffer as ArrayBuffer)!;
    expect(manifest.files).toHaveLength(47);
    expect(manifest.name).toBe('match-01.3dheat');
    expect(manifest.files.map((f) => f.path)).toEqual(p.map((x) => x.file.name));
    expect(new TextDecoder().decode(ds[1])).not.toContain('wt-matches');
    // The session says the list is published: the room offers the whole pick.
    useSessionStore.setState({ info: { name: '', waitingRoom: false, passwordSet: false, tls: false, exposed: false, maxClients: 8, dataset: { name: need.name, hash: ds[0], size: need.size, levelName: '', levelHash: '', published: true } } });
    const offer = hostRoom().offers.find((o) => o.kind === 'data');
    expect(offer).toMatchObject({ need: need.id, files: 47, manifest: ds[0], name: 'match-01.3dheat' });
    expect(hostRoom().needs.find((n) => n.kind === 'data')!.name).toBe('match-01.3dheat');
  });

  it('a folder with other files in it: what travels are its matches and what is read beside them', async () => {
    const server = fakeServer();
    vi.stubGlobal('fetch', server.fetchFn);
    const f = (path: string) => ({ file: new File([`of ${path}`], path.split('/').pop()!), relativePath: path });
    const tables = [f('m/a.parquet'), f('m/b.parquet')];
    const beside = [f('m/a.match.json'), f('m/a.influences.parquet'), f('m/b.objectives.parquet'), f('m/B.view.parquet')];
    const other = ['m/a.messages.parquet', 'm/c.match.json', 'm/c.influences.parquet', 'm/town.glb', 'm/town.layouts.json', 'm/notes.txt', 'm/letter.docx', 'm/a.pdf', 'm/a.txt', 'm/more/list.csv'].map(f);
    const p = [...other.slice(0, 4), ...tables, ...beside, ...other.slice(4)];
    noteDataFiles(tables.map((x) => x.file), p);
    expect(loadedData().source).toHaveLength(p.length);
    const need = hostRoom().needs.find((n) => n.kind === 'data')!;
    expect(need).toMatchObject({ files: 6 });
    await publishLoadedData();
    const sent = [...server.store.values()].map((b) => new TextDecoder().decode(b)).filter((s) => s.startsWith('of '));
    expect(sent.sort()).toEqual([...tables, ...beside].map((x) => `of ${x.relativePath}`).sort());
    const list = readDataManifest([...server.store.values()].find((b) => b[0] === 0x7b)!.slice().buffer as ArrayBuffer)!;
    expect(list.files.map((x) => x.path).sort()).toEqual([...tables, ...beside].map((x) => x.file.name).sort());
    // The member fetches it: those files arrive, and loaded they are what the host needs of it.
    const list0 = [...server.store.entries()].find(([, b]) => b[0] === 0x7b)![0];
    noteDataFiles([]);
    await loadPublishedData({ name: 'm', hash: list0 });
    const got = useDataHandoff.getState().picked!;
    expect(got.map((x) => x.relativePath).sort()).toEqual([...tables, ...beside].map((x) => x.file.name).sort());
    noteDataFiles(got.filter((x) => /^[ab]\.parquet$/.test(x.file.name)).map((x) => x.file), got);
    expect(hostRoom().needs.find((n) => n.kind === 'data')!.id).toBe(need.id);
  });

  it('of a pick, only the matches loaded are shared; one loaded later is another question', async () => {
    const server = fakeServer();
    vi.stubGlobal('fetch', server.fetchFn);
    const p = pick(4);
    noteDataFiles([p[1].file], p, [], 1);
    expect(loadedData()).toMatchObject({ matches: 1, picked: [p[1]] });
    const asked = loadedData();
    const one = hostRoom().needs.find((n) => n.kind === 'data')!;
    // More loaded between the question and the answer: nothing of either goes.
    noteDataFiles([p[1].file, p[2].file], p, [], 2);
    expect(await publishLoadedData(asked)).toBe(false);
    expect(server.store.size).toBe(0);
    const two = hostRoom().needs.find((n) => n.kind === 'data')!;
    expect(two.id).not.toBe(one.id);
    noteDataFiles([p[1].file], p, [], 1);
    expect(await publishLoadedData(loadedData())).toBe(true);
    // The match and the list.
    expect(server.store.size).toBe(2);
    expect(saidYesTo(p[1].file)).toBe(true);
    noteDataFiles([p[1].file, p[2].file], p, [], 2);
    expect(saidYesTo(p[2].file)).toBe(false);
    // Loaded now, not shared: its name is not said.
    expect(hostRoom().needs.find((n) => n.kind === 'data')!.name).toBe('');
    expect(hostRoom().offers.find((o) => o.kind === 'data')).toBeUndefined();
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
    expect(handed.picked!.map((x) => x.relativePath)).toEqual(p.map((x) => x.file.name));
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

  it('two recordings shown as one: the members get that with the files, their own is not fetched, and showing them apart sends no file again', async () => {
    const server = fakeServer();
    vi.stubGlobal('fetch', server.fetchFn);
    const lists = () => [...server.store.entries()].filter(([, b]) => b[0] === 0x7b).map(([h]) => h);
    const says = (hash: string, size: number) => useSessionStore.setState({ info: { name: '', waitingRoom: false, passwordSet: false, tls: false, exposed: false, maxClients: 8, dataset: { name: 'wt-matches', hash, size, levelName: '', levelHash: '', published: true } } });
    const p = pick(2);
    const size = p.reduce((n, x) => n + x.file.size, 0);
    const link = { keys: ['k1', 'k2'], hand: { k2: 12.5 } };
    noteDataFiles(p.map((x) => x.file), p, [link]);
    const asOne = hostRoom().needs.find((n) => n.kind === 'data')!.id;
    await publishLoadedData();
    const [first] = lists();
    says(first, size);
    expect(hostRoom().offers.find((o) => o.kind === 'data')).toMatchObject({ need: asOne, manifest: first });
    // A member with the second recording already loaded: its own copy is taken.
    noteDataFiles([p[1].file], [p[1]]);
    await loadPublishedData({ name: 'x', hash: first });
    expect(server.stats().fetches).toBe(2);
    expect(useDataHandoff.getState().links).toEqual([link]);
    expect(useDataHandoff.getState().picked).toHaveLength(2);
    // Loaded so, it has what the host needs of it; the same files apart are not that.
    noteDataFiles(p.map((x) => x.file), p, [link]);
    expect(hostRoom().needs.find((n) => n.kind === 'data')!.id).toBe(asOne);
    noteDataFiles(p.map((x) => x.file), p, []);
    expect(hostRoom().needs.find((n) => n.kind === 'data')!.id).not.toBe(asOne);
    // The host shows them apart: a new list, the files are there already.
    const stored = server.store.size;
    const posts = () => server.fetchFn.mock.calls.filter(([, init]) => init?.method === 'POST').length;
    const before = posts();
    await shareRegrouped();
    expect(server.store.size).toBe(stored + 1);
    expect(posts()).toBe(before + 1);
    const second = lists().find((h) => h !== first)!;
    says(second, size);
    await loadPublishedData({ name: 'x', hash: second });
    expect(useDataHandoff.getState().links).toEqual([]);
    // Nothing changed since: nothing is sent.
    await shareRegrouped();
    expect(server.store.size).toBe(stored + 1);
  });

  it('a list with made-up links of no sense is read without them', () => {
    const enc = (merges: unknown) => new TextEncoder().encode(JSON.stringify({ format: '3dheat-share', version: 1, kind: 'data', name: 'n', files: [{ path: 'a', hash: 'a'.repeat(64), size: 3 }], merges })).buffer as ArrayBuffer;
    for (const bad of ['x', [null], [{ keys: ['one'] }], [{ keys: [1, 2] }], [{ keys: Array.from({ length: 40 }, (_, i) => `k${i}`) }]]) expect(readDataManifest(enc(bad))).not.toHaveProperty('merges');
    expect(readDataManifest(enc([{ keys: ['a', 'b'], hand: { a: 0, b: 'x', c: 3 } }]))?.merges).toEqual([{ keys: ['a', 'b'], hand: { a: 0 } }]);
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
