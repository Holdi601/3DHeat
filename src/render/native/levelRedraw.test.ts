import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Level } from '../level';
import { SceneAgain } from './levelArrival';
import { NativeRenderer } from './nativeRenderer';

/**
 * The app's viewport without a card, as far as a level goes (native/crates/viewport/src/viewport.rs): the parts are put
 * together and made ready after `delay` ms, a level of several slabs shows one more with each scene drawn, and the
 * snapshot says how far it is.
 */
class FakeViewport {
  delay = 500;
  slabs = 1;
  done: number | null = null;
  meshes = 0;
  shown = 0;
  /** What of the level the last scene drawn has in it (0..1). */
  picture = 0;
  /** An app from before `levelDone`. */
  silent = false;

  invoke = async (cmd: string, args?: unknown): Promise<unknown> => {
    if (cmd === 'viewport_start') return 'made-up card (Dx12, texture 16384, buffer 2147483644)';
    if (cmd === 'viewport_snapshot') return JSON.stringify(this.silent ? {} : { levelDone: this.done, levelRevealing: this.shown < this.meshes });
    if (cmd === 'viewport_level') {
      const b = args as Uint8Array;
      const [id, total] = new Uint32Array(b.buffer.slice(b.byteOffset, b.byteOffset + 16));
      const none = total === 4;
      setTimeout(() => {
        this.meshes = none ? 0 : this.slabs;
        this.shown = this.meshes === 1 ? 1 : 0;
        this.done = id;
      }, none ? 1 : this.delay);
    }
    return null;
  };

  scene(): void {
    this.picture = this.meshes ? this.shown / this.meshes : 0;
    if (this.shown < this.meshes) this.shown++;
  }
}

const level = (): Level =>
  ({
    kind: 'model',
    name: 'made-up',
    vertices: new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1]),
    normals: null,
    uvs: null,
    indices: new Uint32Array([0, 1, 2]),
    groundIndices: new Uint32Array([0, 1, 2]),
    structureIndices: new Uint32Array(0),
    structureEdges: new Uint32Array(0),
    waterIndices: new Uint32Array(0),
    bounds: { minX: 0, minY: 0, minZ: 0, maxX: 1, maxY: 0, maxZ: 1 },
  }) as unknown as Level;

describe('a level that is ready long after the last scene, in a view nobody touches', () => {
  let app: FakeViewport;
  let r: NativeRenderer;
  beforeEach(async () => {
    vi.useFakeTimers();
    app = new FakeViewport();
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke: app.invoke });
    vi.stubGlobal('document', { documentElement: { classList: { add() {}, remove() {}, contains: () => false } }, querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, removeEventListener() {} });
    vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {}, devicePixelRatio: 1 });
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    const canvas = { parentElement: null, getBoundingClientRect: () => ({ left: 0, top: 0, width: 800 }) } as unknown as HTMLCanvasElement;
    const made = NativeRenderer.create(canvas);
    await vi.advanceTimersByTimeAsync(100);
    r = await made;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  /** `ms` of the engine's frames at 60 Hz, the heat settled: a scene only where `SceneAgain` asks for one. */
  const stand = async (ms: number) => {
    const again = new SceneAgain();
    let scenes = 0;
    for (let t = 0; t < ms; t += 16) {
      if (again.frames(r)) {
        app.scene();
        scenes++;
      }
      await vi.advanceTimersByTimeAsync(16);
    }
    return scenes;
  };

  it('is drawn once it is in place, and the view rests again', async () => {
    r.setLevel(level());
    app.scene(); // the scene the change of level brings, too early
    expect(await stand(2000)).toBe(1);
    expect(app.picture).toBe(1);
    expect(await stand(2000)).toBe(0);
  });

  it('is drawn slab by slab to the last one, however late it comes', async () => {
    app.slabs = 7;
    app.delay = 20_000;
    r.setLevel(level());
    app.scene();
    expect(await stand(19_000)).toBe(0);
    await stand(4000);
    expect(app.picture).toBe(1);
    expect(await stand(2000)).toBe(0);
  });

  it('an older app that says nothing of it does not keep the page asking for ever', async () => {
    app.silent = true;
    r.setLevel(level());
    await stand(62_000);
    expect(r.levelPending).toBe(false);
  });
});
