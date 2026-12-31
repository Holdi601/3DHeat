import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/** A worker that only does what the test tells it. */
class FakeWorker {
  static made: FakeWorker[] = [];
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: ((ev: { message: string }) => void) | null = null;
  ended = false;
  sent: unknown[] = [];
  constructor() {
    FakeWorker.made.push(this);
  }
  postMessage(m: unknown) {
    this.sent.push(m);
  }
  terminate() {
    this.ended = true;
  }
}

beforeEach(() => {
  FakeWorker.made = [];
  vi.stubGlobal('Worker', FakeWorker);
});
afterEach(() => vi.unstubAllGlobals());

const level = async (id: number) => {
  const { packParts } = await import('./partTable');
  return { id, kind: 'done', vertices: new Float32Array(9), parts: packParts([], [], []), shape: 'a' };
};
const file = new File([], 'a.glb');

it("a fault while the last level's surface index is made leaves the next level's load alone", async () => {
  const { ModelLoader } = await import('./modelLoader');
  const loader = new ModelLoader();
  const first = loader.load(file, 1);
  const [one] = FakeWorker.made;
  one!.onmessage!({ data: await level(1) });
  await first;
  expect(one!.ended).toBe(false);

  let failed: unknown = null;
  const second = loader.load(file, 1).catch((e: unknown) => (failed = e));
  const two = FakeWorker.made[1]!;
  one!.onerror!({ message: 'out of memory' });
  expect(one!.ended).toBe(true);
  expect(two.ended).toBe(false);
  two.onmessage!({ data: await level(2) });
  await second;
  expect(failed).toBeNull();
});

it('a worker whose surface index fails is ended: the level stays without one', async () => {
  const { ModelLoader } = await import('./modelLoader');
  const loader = new ModelLoader();
  const load = loader.load(file, 1);
  const [one] = FakeWorker.made;
  one!.onmessage!({ data: await level(1) });
  one!.onmessage!({ data: { id: 1, kind: 'error', message: 'too big' } });
  expect(one!.ended).toBe(true);
  expect((await load).lineIndex?.index).toBeNull();
});
