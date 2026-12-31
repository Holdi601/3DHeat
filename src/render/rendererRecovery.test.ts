import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SceneAgain } from './native/levelArrival';

/**
 * The runtime safety net (`Engine.recoverRenderer`), without a GPU: a renderer that says it is
 * lost is let go, a web one made on the same canvas without the native viewport, and the next
 * frame hands it the rows, the level and line heat's routes again - the view, the playhead and
 * the settings untouched.
 */
const made: Array<{ canvas: unknown; preference: string; options: { web?: boolean } | undefined }> = [];
let failCreate = false;
/** Whether the native viewport starts again. */
let nativeStarts = false;
/** Canvases no renderer can be made on (one holding a context of another kind). */
const refuse = new Set<unknown>();

const fakeRenderer = (kind: string) => ({
  kind,
  lost: null as string | null,
  gpuName: `${kind} gpu`,
  gpuBudgetBytes: 0,
  residentRows: 7,
  droppedRows: 0,
  gpuBytesUsed: 123,
  setDataset: vi.fn(),
  setLevel: vi.fn(),
  setLines: vi.fn(),
  dispose: vi.fn(),
});

vi.mock('./createRenderer', () => ({
  createRenderer: vi.fn(async (canvas: unknown, preference: string, options?: { web?: boolean }) => {
    made.push({ canvas, preference, options });
    if (failCreate || refuse.has(canvas)) throw new Error('no adapter');
    const kind = preference === 'webgl2' ? 'webgl2' : preference === 'native' && nativeStarts && !options?.web ? 'native' : 'webgpu';
    return { renderer: fakeRenderer(kind), backend: kind, fallbackReason: null };
  }),
}));

const { Engine } = await import('./engine');
const { useStore } = await import('../state/store');

interface Seam {
  canvas: unknown;
  renderer: ReturnType<typeof fakeRenderer> | null;
  dataset: unknown;
  level: unknown;
  lines: unknown;
  rebind: number;
  geometrySig: string;
  lutSig: string;
  accumFrames: number;
  playhead: number;
  backendFallbackReason: string | null;
  live: { backend: string; gpuName: string | null; residentRows: number; droppedRows: number; gpuBytes: number };
  onRendererRecovered: ((ok: boolean, from: string, to: string | null, reason: string) => void) | null;
  recoverRenderer(reason: string): Promise<void>;
  rebindRenderer(renderer: unknown, s: unknown): void;
}

/** A canvas in a page: what `freshDrawCanvas` puts after it is kept in `after`. */
function pageCanvas() {
  const after: Array<{ removed: boolean; style: Record<string, string> }> = [];
  return {
    after,
    width: 800,
    height: 600,
    parentElement: {},
    insertAdjacentElement: vi.fn((_where: string, c: { removed: boolean; style: Record<string, string> }) => after.push(c)),
  };
}

function freshCanvases() {
  vi.stubGlobal('document', {
    createElement: () => {
      const c = { removed: false, style: {} as Record<string, string>, width: 0, height: 0, className: '', setAttribute: vi.fn(), remove: () => (c.removed = true) };
      return c;
    },
  });
}

function engine(): Seam {
  const e = Object.create(Engine.prototype) as Seam;
  const canvas = pageCanvas();
  Object.assign(e, {
    canvas,
    drawCanvas: canvas,
    disposed: false,
    recovering: false,
    rebind: 0,
    raf: 0,
    backendPreference: 'native',
    renderer: fakeRenderer('native'),
    dataset: { id: 'd', count: 10 },
    level: { kind: 'model' },
    damage: { drawn: (l: unknown) => l },
    lines: { routes: 1 },
    geometrySig: 'old',
    windowSig: 'old',
    compositeSig: 'old',
    lutSig: 'old',
    curveSig: 'old',
    accumFrames: 9,
    playhead: 42,
    forceRenderFrames: 0,
    sceneAgain: new SceneAgain(),
    worldFrames: { clear: vi.fn() },
    live: { backend: 'native', gpuName: null, residentRows: 0, droppedRows: 0, gpuBytes: 0 },
    backendFallbackReason: null,
    webLostAt: null,
    nativeLostAt: null,
    onRendererRecovered: null,
  });
  return e;
}

beforeEach(() => {
  made.length = 0;
  failCreate = false;
  nativeStarts = false;
  refuse.clear();
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1));
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('the runtime safety net', () => {
  it('starts a lost native viewport again, and hands over to the web engine when it is lost again soon', async () => {
    nativeStarts = true;
    const e = engine();
    const old = e.renderer!;
    const said: unknown[] = [];
    e.onRendererRecovered = (...a) => said.push(a);
    await e.recoverRenderer('GPU device lost');
    expect(old.dispose).toHaveBeenCalledOnce();
    expect(e.renderer).not.toBe(old);
    expect(e.live.backend).toBe('native');
    expect(e.rebind).toBe(2);
    await e.recoverRenderer('GPU device lost');
    expect(e.live.backend).toBe('webgpu');
    expect(made.map((m) => [m.preference, m.options?.web ?? false])).toEqual([['native', false], ['auto', true]]);
    expect(said).toEqual([[true, 'native', 'native', 'GPU device lost'], [true, 'native', 'webgpu', 'GPU device lost']]);
  });

  it('lets the lost native viewport go and takes the web renderer where the native one does not start', async () => {
    const e = engine();
    const old = e.renderer!;
    const said: unknown[] = [];
    e.onRendererRecovered = (...a) => said.push(a);
    await e.recoverRenderer('GPU device lost');
    expect(old.dispose).toHaveBeenCalledOnce();
    expect(made).toEqual([{ canvas: e.canvas, preference: 'native', options: undefined }]);
    expect(e.renderer?.kind).toBe('webgpu');
    expect(e.live.backend).toBe('webgpu');
    expect(e.backendFallbackReason).toBe('GPU device lost');
    expect(e.rebind).toBe(2);
    expect(said).toEqual([[true, 'native', 'webgpu', 'GPU device lost']]);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('GPU device lost'));
  });

  it('runs once however many frames see the loss', async () => {
    const e = engine();
    await Promise.all([e.recoverRenderer('lost'), e.recoverRenderer('lost'), e.recoverRenderer('lost')]);
    expect(made).toHaveLength(1);
  });

  it('keeps WebGL2 for someone who asked for it', async () => {
    const e = engine();
    (e as unknown as { backendPreference: string }).backendPreference = 'webgl2';
    e.renderer = fakeRenderer('webgl2');
    await e.recoverRenderer('lost');
    expect(made[0].preference).toBe('webgl2');
  });

  it('says so when no web renderer could take over', async () => {
    failCreate = true;
    const e = engine();
    const said: unknown[] = [];
    e.onRendererRecovered = (...a) => said.push(a);
    await e.recoverRenderer('lost');
    expect(e.renderer).toBeNull();
    expect(e.live.backend).toBe('none');
    expect(said).toEqual([[false, 'native', null, 'lost']]);
  });

  it('hands the new renderer the rows, the level and the routes, and forgets what was sent', async () => {
    const e = engine();
    await e.recoverRenderer('lost');
    const r = e.renderer!;
    const s = { dataset: e.dataset, level: e.level, lines: {}, budget: useStore.getState().budget };
    e.rebindRenderer(r, s);
    expect(r.setDataset).toHaveBeenCalledWith(e.dataset);
    expect(r.setLevel).toHaveBeenCalledWith(e.level);
    expect(r.setLines).toHaveBeenCalledWith(e.lines, s.lines);
    expect(e.rebind).toBe(0);
    expect(e.geometrySig).toBe('');
    expect(e.lutSig).toBe('');
    expect(e.accumFrames).toBe(0);
    expect(e.live.residentRows).toBe(7);
    // Nothing of this is a new load: the playhead stays where it was.
    expect(e.playhead).toBe(42);
  });

  it('leaves a load that arrived meanwhile to the usual path', async () => {
    const e = engine();
    await e.recoverRenderer('lost');
    const r = e.renderer!;
    e.rebindRenderer(r, { dataset: { id: 'new' }, level: null, lines: {}, budget: useStore.getState().budget });
    expect(r.setDataset).not.toHaveBeenCalled();
    expect(r.setLevel).not.toHaveBeenCalled();
    expect(r.setLines).not.toHaveBeenCalled();
  });

  it('makes the new renderer on the same canvas once a lost WebGL2 context is given back', async () => {
    const e = engine();
    const old = Object.assign(fakeRenderer('webgl2'), { contextRestored: vi.fn(async () => true) });
    e.renderer = old;
    await e.recoverRenderer('WebGL2 context lost');
    expect(old.contextRestored).toHaveBeenCalledOnce();
    expect(old.dispose).toHaveBeenCalledOnce();
    expect(made.map((m) => m.canvas)).toEqual([e.canvas]);
    expect((e.canvas as unknown as ReturnType<typeof pageCanvas>).after).toHaveLength(0);
    expect(e.renderer).not.toBeNull();
  });

  it('draws on a fresh canvas over the page canvas when the lost context stays lost', async () => {
    freshCanvases();
    const e = engine();
    e.renderer = Object.assign(fakeRenderer('webgl2'), { contextRestored: vi.fn(async () => false) });
    await e.recoverRenderer('WebGL2 context lost');
    const page = e.canvas as unknown as ReturnType<typeof pageCanvas>;
    expect(page.after).toHaveLength(1);
    expect(made.map((m) => m.canvas)).toEqual([page.after[0]]);
    expect(page.after[0].style.pointerEvents).toBe('none');
    expect((e as unknown as { paintCanvas: unknown }).paintCanvas).toBe(page.after[0]);
    expect(e.renderer).not.toBeNull();
  });

  it('falls to WebGL2 on a fresh canvas when the old canvas gives no context (a WebGPU one)', async () => {
    freshCanvases();
    const e = engine();
    e.renderer = fakeRenderer('webgpu');
    refuse.add(e.canvas);
    const said: unknown[] = [];
    e.onRendererRecovered = (...a) => said.push(a);
    await e.recoverRenderer('WebGPU device lost');
    const page = e.canvas as unknown as ReturnType<typeof pageCanvas>;
    expect(made.map((m) => [m.canvas, m.preference])).toEqual([
      [e.canvas, 'auto'],
      [page.after[0], 'webgl2'],
    ]);
    expect(e.live.backend).toBe('webgl2');
    expect(said).toEqual([[true, 'webgpu', 'webgl2', 'WebGPU device lost']]);
  });

  it('takes the fresh canvas away again when nothing can draw on it either', async () => {
    freshCanvases();
    const e = engine();
    e.renderer = fakeRenderer('webgpu');
    failCreate = true;
    await e.recoverRenderer('WebGPU device lost');
    const page = e.canvas as unknown as ReturnType<typeof pageCanvas>;
    expect(page.after).toHaveLength(1);
    expect(page.after[0].removed).toBe(true);
    expect((e as unknown as { paintCanvas: unknown }).paintCanvas).toBe(e.canvas);
    expect(e.renderer).toBeNull();
  });

  it('goes to WebGL2 when WebGPU is lost again soon after the last loss', async () => {
    freshCanvases();
    const e = engine();
    e.renderer = fakeRenderer('webgpu');
    await e.recoverRenderer('WebGPU device lost');
    expect(e.live.backend).toBe('webgpu');
    e.renderer = fakeRenderer('webgpu');
    refuse.add(e.canvas);
    await e.recoverRenderer('WebGPU device lost');
    expect(made.map((m) => m.preference)).toEqual(['auto', 'webgl2', 'webgl2']);
    expect(e.live.backend).toBe('webgl2');
  });
});

describe('frames that throw (FB12-R1)', () => {
  type Failing = Seam & { frameFailed(err: unknown): void; frameFailures: number; frameFailRecoveredAt: number; uploadAnnounced: unknown };

  it('reports the first failure, makes a fresh renderer after a run of them, and only once a minute', async () => {
    const { FRAME_FAILS_RECOVER } = await import('./engine');
    const e = engine() as Failing;
    Object.assign(e, { frameFailures: 0, frameFailRecoveredAt: -Infinity, uploadAnnounced: null });
    const recover = vi.spyOn(e, 'recoverRenderer').mockResolvedValue(undefined);
    const thrown: unknown[] = [];
    vi.stubGlobal('queueMicrotask', (f: () => void) => {
      try {
        f();
      } catch (err) {
        thrown.push(err);
      }
    });
    const err = new Error('bad frame');
    for (let i = 0; i < FRAME_FAILS_RECOVER - 1; i++) e.frameFailed(err);
    expect(thrown).toEqual([err]);
    expect(recover).not.toHaveBeenCalled();
    e.frameFailed(err);
    expect(recover).toHaveBeenCalledOnce();
    expect(recover.mock.calls[0][0]).toContain('bad frame');
    // Still failing on the fresh renderer: not another round of renderers within the minute.
    for (let i = 0; i < FRAME_FAILS_RECOVER * 3; i++) e.frameFailed(err);
    expect(recover).toHaveBeenCalledOnce();
  });

  it('clears "Uploading N rows" when taking a dataset up throws', () => {
    const e = engine() as Failing;
    Object.assign(e, { frameFailures: 0, frameFailRecoveredAt: -Infinity });
    e.uploadAnnounced = e.dataset;
    vi.stubGlobal('queueMicrotask', () => {});
    useStore.getState().setLoad({ active: true, label: 'Uploading 10 rows', fraction: null, rowsSoFar: 10, error: null });
    e.frameFailed(new RangeError('Array buffer allocation failed'));
    const load = useStore.getState().load;
    expect(load.active).toBe(false);
    expect(load.error).toContain('allocation failed');
  });
});
