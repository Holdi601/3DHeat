import { createHash } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fetchResumable } from './dataShare';
import { fetchShared } from './assets';
import { arrive, FileHash, fileSha256 } from './fileHash';
import { dropTaken } from './sessionFiles';
import { useSessionStore } from './store';
import { Sha256 } from './sha256';

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const made = (n: number, k = 7) => Uint8Array.from({ length: n }, (_, i) => i * k + (i >> 9));
/** The largest piece of a file read as an array since the start of a test. */
let most = 0;
const read = Blob.prototype.arrayBuffer;

beforeEach(() => {
  most = 0;
  vi.spyOn(Blob.prototype, 'arrayBuffer').mockImplementation(function (this: Blob) {
    most = Math.max(most, this.size);
    return read.call(this);
  });
});
afterEach(async () => {
  await dropTaken();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it('hashes pieces of any size as the whole', () => {
  for (const n of [0, 1, 55, 56, 63, 64, 65, 119, 120, 128, 1000]) {
    const b = made(n);
    for (const step of [1, 7, 64, 100, 1000]) {
      const h = new Sha256();
      for (let at = 0; at < n; at += step) h.update(b.subarray(at, at + step));
      expect(h.hex(), `${n} bytes by ${step}`).toBe(sha(b));
    }
  }
});

it('says the length of a file past half a gigabyte right', () => {
  // 2^29 bytes are 2^32 bits: the length's upper word.
  const zeros = new Uint8Array(1 << 20);
  const h = new Sha256(), want = createHash('sha256');
  const many = 513;
  for (let i = 0; i < many; i++) {
    h.update(zeros);
    want.update(zeros);
  }
  expect(h.hex()).toBe(want.digest('hex'));
}, 60_000);

// A shared map was read whole on the page twice (once to check it, once to keep it), and one past 2 GB, a browser's
// longest array, was refused after it had all arrived.
it('never reads a shared map or recording whole on the page', async () => {
  const big = made(21 << 20), list = new TextEncoder().encode(JSON.stringify({ format: '3dheat-share', version: 1, kind: 'level', name: 'made up', game: 'synth', files: [{ path: 'map.glb', hash: sha(big), size: big.length }] }));
  const served = new Map([big, list].map((b) => [sha(b), b]));
  vi.stubGlobal('location', new URL('http://127.0.0.1:1/'));
  let cut = 0;
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const b = served.get(String(url).split('/').pop()!)!;
    const from = Number(/bytes=(\d+)-/.exec(new Headers(init?.headers).get('range') ?? '')?.[1] ?? 0);
    // The first try of the recording breaks off after 9 MB.
    const to = cut++ === 2 ? 9 << 20 : b.length;
    let at = from;
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        if (at >= to) return to < b.length ? c.error(new Error('the line dropped')) : c.close();
        c.enqueue(b.slice(at, Math.min(to, at + 65_536)));
        at += 65_536;
      },
    });
    return new Response(body, { status: from ? 206 : 200 });
  });
  const { files } = await fetchShared({ id: 'a', kind: 'level', game: 'synth', name: 'made up', size: 1, files: 1, manifest: sha(list) } as never);
  expect(files[0].size).toBe(big.length);
  useSessionStore.setState({ state: 'open' } as never);
  const file = await fetchResumable(sha(big), big.length, () => {}, () => {});
  expect(cut).toBe(4);
  expect(most).toBeLessThanOrEqual(8 << 20);
  expect(sha(new Uint8Array(await read.call(file)))).toBe(sha(big));
}, 30_000);

it('hashes a file in its worker the same, by the browser or by pieces', async () => {
  /** The worker's own code, run here; each its own copy of the module. */
  class Here {
    onmessage: ((e: { data: unknown }) => void) | null = null;
    onerror = null;
    private ready: Promise<void>;
    private take: ((e: { data: unknown }) => void) | null = null;
    constructor() {
      const scope = { postMessage: (data: unknown) => this.onmessage?.({ data }), onmessage: null as ((e: { data: unknown }) => void) | null };
      this.ready = Promise.resolve().then(async () => {
        vi.resetModules();
        vi.stubGlobal('self', scope);
        await import('./fileHashWorker');
        this.take = scope.onmessage;
      });
    }
    postMessage(data: unknown) {
      this.ready = this.ready.then(() => this.take!({ data }));
    }
    terminate() {
      ended++;
    }
  }
  let ended = 0;
  vi.stubGlobal('Worker', Here);
  const b = made(9 << 20, 13);
  expect(await fileSha256(new Blob([b]))).toBe(sha(b));
  const h = new FileHash();
  for (let i = 0; i < b.length; i += 3 << 20) h.add(new Blob([b.slice(i, i + (3 << 20))]));
  expect(await h.hex()).toBe(sha(b));
  const got = await arrive(new Response(b));
  expect([got.hash, got.file.size, ended >= 3]).toEqual([sha(b), b.length, true]);
  // Small ones need none.
  ended = 0;
  expect(await fileSha256(new Blob(['a list']))).toBe(sha(new TextEncoder().encode('a list')));
  expect(await fileSha256(new Blob([]))).toBe(sha(new Uint8Array(0)));
  expect(ended).toBe(0);
});
