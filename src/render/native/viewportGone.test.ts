import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Dataset } from '../../state/types';
import { useHandover } from '../../data/handover';
import type { Level } from '../level';
import { NativeRenderer } from './nativeRenderer';

/**
 * A viewport given up in the middle of its level (2027-01-02, seen in the app on a large map): the commands name the
 * window, not the viewport, so what the old renderer went on trying to send reached the one started in its place.
 */
class FakeApp {
  /** A viewport is running; while not, every message is refused ("no viewport"). */
  running = false;
  /** The level parts taken: message id, offset. */
  level: [number, number][] = [];
  /** Commands that carry data, sent since `mark`. */
  calls: string[] = [];
  invoke = async (cmd: string, args?: unknown): Promise<unknown> => {
    this.calls.push(cmd);
    if (cmd === 'viewport_start') {
      this.running = true;
      return 'made-up card (Dx12, texture 16384, buffer 2147483644)';
    }
    if (cmd === 'viewport_stop') this.running = false;
    if (cmd === 'viewport_snapshot') return '{}';
    if (['viewport_level', 'viewport_dataset', 'viewport_chunk', 'viewport_mesh', 'viewport_tracks', 'viewport_rows'].includes(cmd)) {
      const there = this.running;
      await new Promise((r) => setTimeout(r, 50));
      if (!there) throw new Error('no viewport');
      if (cmd === 'viewport_level') {
        const b = args as Uint8Array;
        const [id, , at] = new Uint32Array(b.buffer.slice(b.byteOffset, b.byteOffset + 16));
        this.level.push([id, at]);
      }
    }
    return null;
  };
}

/** 20 MB of vertices: several parts. */
const level = (): Level =>
  ({
    kind: 'model',
    name: 'made-up',
    vertices: new Float32Array(5 * 1024 * 1024 - 2),
    uvs: null,
    indices: new Uint32Array([0, 1, 2]),
    structureIndices: new Uint32Array(0),
    structureEdges: new Uint32Array(0),
    waterIndices: new Uint32Array(0),
    bounds: { minX: 0, minY: 0, minZ: 0, maxX: 1, maxY: 0, maxZ: 1 },
  }) as unknown as Level;

const match = (): Dataset => {
  const n = 1000;
  return { count: n, px: new Float32Array(n), py: new Float32Array(n), pz: new Float32Array(n), time: null, lifetime: null, attrs: [], native: null } as unknown as Dataset;
};

describe('a viewport given up in the middle of its level', () => {
  let app: FakeApp;
  const canvas = { parentElement: null, getBoundingClientRect: () => ({ left: 0, top: 0, width: 800 }) } as unknown as HTMLCanvasElement;
  const start = async () => {
    const made = NativeRenderer.create(canvas);
    await vi.advanceTimersByTimeAsync(200);
    return made;
  };
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    app = new FakeApp();
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke: app.invoke });
    vi.stubGlobal('document', { documentElement: { classList: { add() {}, remove() {}, contains: () => false } }, querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, removeEventListener() {} });
    vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {}, devicePixelRatio: 1 });
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('sends nothing more, also once another viewport would take it', async () => {
    const old = await start();
    old.setDataset(match());
    old.setLevel(level());
    await vi.advanceTimersByTimeAsync(170);
    expect(app.level.length).toBeGreaterThan(1);
    expect(app.level.length).toBeLessThan(5);
    old.dispose();
    await vi.advanceTimersByTimeAsync(100);
    app.calls.length = 0;
    app.level.length = 0;
    await start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(app.level).toEqual([]);
    expect(app.calls.filter((c) => c !== 'viewport_snapshot' && c !== 'viewport_start' && c !== 'viewport_channel' && c !== 'viewport_sync' && c !== 'viewport_mesh')).toEqual([]);
    // Nor does the line over the view wait for what nobody sends any more.
    expect(Object.keys(useHandover.getState().waiting)).toEqual([]);
  });

  it('the one in its place gets the level once, from its beginning', async () => {
    const old = await start();
    old.setLevel(level());
    await vi.advanceTimersByTimeAsync(170);
    old.dispose();
    await vi.advanceTimersByTimeAsync(100);
    app.level.length = 0;
    const next = await start();
    next.setLevel(level());
    await vi.advanceTimersByTimeAsync(60_000);
    const ids = [...new Set(app.level.map(([id]) => id))];
    // "No level" and the level: two messages, each part once.
    expect(ids.length).toBe(2);
    const parts = app.level.filter(([id]) => id === ids[1]).map(([, at]) => at);
    expect(parts[0]).toBe(0);
    expect(new Set(parts).size).toBe(parts.length);
  });
});
