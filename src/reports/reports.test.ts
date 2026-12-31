import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { inflateRawSync } from 'node:zlib';
import { FakeRelay } from './fakeRelay';
import { plainState, redactor } from './redact';
import { checkName, packZip, sums } from './zip';

const store = new Map<string, string>();
const zips = new Map<string, Blob>();
let relay: FakeRelay;

// The ZIPs kept in memory: node has no IndexedDB. Everything else is the real thing.
vi.mock('./vault', async (real) => ({
  ...(await real<typeof import('./vault')>()),
  putZip: async (id: string, z: Blob) => void zips.set(id, z),
  readZip: async (id: string, from: number, len: number) => zips.get(id)?.slice(from, from + len) ?? null,
  keepZips: async (ids: string[]) => void [...zips.keys()].forEach((k) => ids.includes(k) || zips.delete(k)),
}));

async function fresh() {
  vi.resetModules();
  const s = await import('./store');
  const c = await import('./client');
  c.wire.url = 'https://relay.test';
  c.wire.fetch = async (url, init) => {
    const body = init.body instanceof Blob ? new Uint8Array(await init.body.arrayBuffer()) : new TextEncoder().encode(String(init.body ?? ''));
    const a = relay.handle(init.method!, new URL(url).pathname, init.headers as Record<string, string>, body);
    if (!a) throw new TypeError('no answer');
    return new Response(JSON.stringify(a.body), { status: a.status, headers: a.headers });
  };
  return s;
}

// The first import brings half the viewer with it.
beforeAll(async () => void (await fresh(), await import('./kit')), 60_000);

beforeEach(() => {
  store.clear();
  zips.clear();
  relay = new FakeRelay();
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
});
vi.setConfig({ testTimeout: 30_000 });

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const bytes = (n: number) => new Blob([Uint8Array.from({ length: n }, (_, i) => i % 251)]);
const list = (s: Awaited<ReturnType<typeof fresh>>) => s.useReports.getState().list;

describe('a report and its thread', () => {
  it('goes, is answered, counts as new until read, and is replied to', async () => {
    const s = await fresh();
    const id = await s.addReport({ topic: 'bug', text: 'The map is dark', zip: null });
    await s.sendReports(true);
    const m = list(s)[0];
    expect([m.localId, m.state, relay.issues.size]).toEqual([id, 'sent', 1]);
    expect(relay.issues.get(m.issue!)!.body).toMatchObject({ kind: 'user', topic: 'bug', description: 'The map is dark', localId: id });
    relay.answer(m.issue!, 'Which map?');
    await s.refresh(true);
    expect([s.unread(list(s)), list(s)[0].state]).toEqual([1, 'answered']);
    await s.markRead(id);
    expect(s.unread(list(s))).toBe(0);
    await s.addReply(id, 'The harbour');
    await s.sendReports(true);
    expect(list(s)[0].thread.map((x) => x.text)).toEqual(['The map is dark', 'Which map?', 'The harbour']);
  });

  it('waits here while nothing answers or the relay is an older one, and is sent after a restart', async () => {
    relay.mode = 'down';
    let s = await fresh();
    await s.addReport({ topic: 'wish', text: 'More colours', zip: null });
    await s.sendReports(true);
    expect([list(s)[0].issue, s.useReports.getState().wait?.why]).toEqual([undefined, 'offline']);
    relay.mode = 'old';
    s = await fresh();
    await s.sendReports(true);
    expect(s.useReports.getState().wait?.why).toBe('old');
    expect(relay.calls).toEqual(['/hello']);
    relay.mode = 'ready';
    s = await fresh();
    await s.sendReports(true);
    expect([relay.issues.size, s.useReports.getState().wait]).toEqual([1, null]);
  });

  it('is one report when the answer to it was lost', async () => {
    const s = await fresh();
    relay.next.set('/report', [{ status: 502, body: {} }]);
    await s.addReport({ topic: 'bug', text: 'x', zip: null });
    await s.sendReports(true);
    await s.sendReports(true);
    expect([relay.issues.size, !!list(s)[0].issue]).toEqual([1, true]);
  });

  it('forgets the words once the developer’s side deleted them after 30 days', async () => {
    const s = await fresh();
    await s.addReport({ topic: 'bug', text: 'secret words', zip: null });
    await s.sendReports(true);
    Object.assign(relay.issues.get(list(s)[0].issue!)!, { state: 'fixed', fixedIn: '0.4.0', cleaned: true });
    await s.refresh(true);
    expect(list(s)[0]).toMatchObject({ state: 'fixed', fixedIn: '0.4.0', cleaned: true, text: '', thread: [] });
    expect([...store.values()].join()).not.toContain('secret words');
  });

  it('is deleted there too, also when that was asked offline', async () => {
    const s = await fresh();
    await s.addReport({ topic: 'bug', text: 'secret words', zip: bytes(100) });
    await s.sendReports(true);
    relay.mode = 'down';
    await s.removeReport(list(s)[0].localId);
    await s.sendReports(true);
    expect([list(s)[0].deleting, list(s)[0].text, relay.issues.size]).toEqual([true, '', 1]);
    relay.mode = 'ready';
    await s.sendReports(true);
    expect([list(s).length, relay.issues.size, relay.parts.size]).toEqual([0, 0, 0]);
  });
});

describe('the ZIP in parts', () => {
  beforeEach(() => void (relay.part = 1000));

  it('sends only the missing parts after a break, also over a restart', async () => {
    let s = await fresh();
    const zip = bytes(3500);
    await s.addReport({ topic: 'crash', text: 'x', zip });
    relay.next.set('/upload-part', []);
    // The third part breaks off.
    const two = relay.handle.bind(relay);
    let n = 0;
    relay.handle = (m, p, h, b) => (p === '/upload-part' && ++n === 3 ? null : two(m, p, h, b));
    await s.sendReports(true);
    expect(list(s)[0].bundle!.sent).toEqual([0, 1]);
    relay.calls = [];
    s = await fresh();
    await s.sendReports(true);
    expect(relay.calls.filter((c) => c === '/upload-part').length).toBe(2);
    const sent = relay.issues.get(list(s)[0].issue!)!.body.bundle as { sha256: string[]; total: string; size: number };
    expect(sent).toMatchObject({ ...(await sums(zip, 1000)), size: 3500 });
    expect(zips.size).toBe(0);
  });

  it('can be held and go on, and starts anew when the relay forgot the upload', async () => {
    const s = await fresh();
    relay.mode = 'down';
    const id = await s.addReport({ topic: 'bug', text: 'x', zip: bytes(2500) });
    await s.sendReports(true);
    await s.pause(id, true);
    relay.mode = 'ready';
    await s.sendReports(true);
    expect(relay.parts.size).toBe(0);
    relay.next.set('/upload-part', [{ status: 201, body: {} }, { status: 410, body: {} }]);
    await s.pause(id, false);
    await s.sendReports(true);
    expect([relay.parts.size, relay.calls.filter((c) => c === '/upload-start').length, !!list(s)[0].issue]).toEqual([3, 2, true]);
  });

  it('over the day’s limit it waits as long as the relay says, and says why', async () => {
    const s = await fresh();
    relay.next.set('/upload-start', [{ status: 429, body: {}, headers: { 'retry-after': '7200' } }]);
    await s.addReport({ topic: 'bug', text: 'x', zip: bytes(10) });
    await s.sendReports(true);
    const w = s.useReports.getState().wait!;
    expect(w.why).toBe('limit');
    expect(w.until - Date.now()).toBeGreaterThan(7_100_000);
    expect(list(s)[0].refused).toBeUndefined();
  });
});

describe('an automatic report', () => {
  const crash = { schema: 1, kind: 'crash', appVersion: '0.3.0', exception: { type: 'X', message: 'y' } } as const;
  it('joins the list once the relay said it is ours, and an older relay never gets the header', async () => {
    for (const mode of ['old', 'ready'] as const) {
      store.clear();
      relay = new FakeRelay();
      relay.mode = mode;
      const s = await fresh();
      const { wire } = await import('./client');
      vi.stubGlobal('fetch', (u: string, i: RequestInit) => wire.fetch(u, i));
      const c = await import('../crash/reports');
      await c.keepReport(crash);
      await c.sendPending();
      expect((await c.listReports())[0].issue).toBeGreaterThan(0);
      await s.loadMine();
      expect(list(s).map((m) => m.auto)).toEqual(mode === 'old' ? [] : ['crash']);
    }
  });
});

describe('what goes into the ZIP', () => {
  it('names go from long texts, whatever their case', () => {
    const clean = redactor(['Jane Doe', 'jane', 'de_secret', 'İstanbul', 'ab', '1234']);
    expect(clean('JANE DOE and Jane on DE_SECRET, İSTANBUL 1234 ab')).not.toMatch(/jane|doe|secret/i);
    expect(clean('JANE DOE!')).toBe('<name>!');
    expect(clean('nothing here')).toBe('nothing here');
    const many = redactor(Array.from({ length: 30_000 }, (_, i) => `player-${i}-x`));
    const long = 'a line of a log with nothing in it player-29999-x\n'.repeat(40_000);
    const t0 = performance.now();
    expect(many(long)).not.toContain('player-29999-x');
    expect(performance.now() - t0).toBeLessThan(5000);
  });

  it('settings and state keep switches, numbers and plain words only', () => {
    const got = plainState({ mode: 'heat-simple', radius: 2.5, on: true, note: 'Call me at home', name: 'jane', token: 'abcdef', 'Jane Doe': 1, big: new Float32Array(9), many: Array(50).fill(1), fn: () => 1 }, redactor(['Jane']));
    expect(got).toMatchObject({ mode: 'heat-simple', radius: 2.5, on: true, note: '(text, 15)', name: '(text, 4)', token: '(set)', big: '(Float32Array, 9)', '(left out)': 1 });
    expect((got as { many: unknown[] }).many).toHaveLength(13);
  });

  it('leaves the assistant\'s key, who you are and names out of the settings', async () => {
    const { settingKey } = await import('./kit');
    for (const k of ['heat3d.ai', 'heat3d.ai.key', 'heat3d.me', 'heat3d-identity', 'heat3d.session', 'heat3d.usage', 'other']) expect(settingKey(k), k).toBe(false);
    for (const k of ['heat3d.language', 'heat3d.globe.layers', 'heat3d.figureCacheMB']) expect(settingKey(k), k).toBe(true);
    expect(plainState({ playerName: 'Zed', title: 'Rush', apiKey: 'abc', theme: 'dark', mode: 'fast' }, redactor([]))).toEqual({ theme: 'dark', playerName: '(text, 3)', title: '(text, 4)', apiKey: '(set)', mode: 'fast' });
  });

  it('is a ZIP others read: names, sizes, checksums', async () => {
    const zip = Buffer.from(await (await packZip([{ path: 'report.txt', data: new Blob(['hello '.repeat(200)]) }, { path: 'match/file-1.bin', data: bytes(300) }])).arrayBuffer());
    let at = zip.readUInt32LE(zip.length - 6);
    const files: Record<string, Buffer> = {};
    for (let i = 0; i < zip.readUInt16LE(zip.length - 12); i++) {
      const [method, crc, size, full, name, local] = [zip.readUInt16LE(at + 10), zip.readUInt32LE(at + 16), zip.readUInt32LE(at + 20), zip.readUInt32LE(at + 24), zip.readUInt16LE(at + 28), zip.readUInt32LE(at + 42)];
      const raw = zip.subarray(local + 30 + zip.readUInt16LE(local + 26), local + 30 + zip.readUInt16LE(local + 26) + size);
      const data = method === 8 ? inflateRawSync(raw) : raw;
      const { crc32 } = await import('../data/zipWrite');
      expect([data.length, crc32(data)]).toEqual([full, crc]);
      files[zip.subarray(at + 46, at + 46 + name).toString()] = data;
      at += 46 + name;
    }
    expect(files['report.txt'].toString()).toBe('hello '.repeat(200));
    expect(files['match/file-1.bin'].length).toBe(300);
    await expect(packZip([{ path: '../x.txt', data: new Blob(['x']) }])).rejects.toThrow();
    expect(['a/b.log', 'a.exe', '/a.txt', 'a\\b.txt', 'x.dmp'].map(checkName)).toEqual([true, false, false, false, true]);
  });
});
