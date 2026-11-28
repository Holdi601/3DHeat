import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The runtime safety net (`Engine.recoverRenderer`), without a GPU: a renderer that says it is
 * lost is let go, a web one made on the same canvas without the native viewport, and the next
 * frame hands it the rows, the level and line heat's routes again - the view, the playhead and
 * the settings untouched.
 */
const made: Array<{ preference: string; options: { web?: boolean } | undefined }> = [];
let failCreate = false;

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
  createRenderer: vi.fn(async (_canvas: unknown, preference: string, options?: { web?: boolean }) => {
    made.push({ preference, options });
    if (failCreate) throw new Error('no adapter');
    return { renderer: fakeRenderer('webgpu'), backend: 'webgpu', fallbackReason: null };
  }),
}));

const { Engine } = await import('./engine');
const { useStore } = await import('../state/store');

interface Seam {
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

function engine(): Seam {
  const e = Object.create(Engine.prototype) as Seam;
  Object.assign(e, {
    canvas: {},
    disposed: false,
    recovering: false,
    rebind: 0,
    raf: 0,
    backendPreference: 'native',
    renderer: fakeRenderer('native'),
    dataset: { id: 'd', count: 10 },
    level: { kind: 'model' },
    lines: { routes: 1 },
    geometrySig: 'old',
    windowSig: 'old',
    compositeSig: 'old',
    lutSig: 'old',
    curveSig: 'old',
    accumFrames: 9,
    playhead: 42,
    forceRenderFrames: 0,
    worldFrames: { clear: vi.fn() },
    live: { backend: 'native', gpuName: null, residentRows: 0, droppedRows: 0, gpuBytes: 0 },
    backendFallbackReason: null,
    onRendererRecovered: null,
  });
  return e;
}

beforeEach(() => {
  made.length = 0;
  failCreate = false;
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1));
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('the runtime safety net', () => {
  it('lets the lost native viewport go and makes a web renderer, never the native one again', async () => {
    const e = engine();
    const old = e.renderer!;
    const said: unknown[] = [];
    e.onRendererRecovered = (...a) => said.push(a);
    await e.recoverRenderer('GPU device lost');
    expect(old.dispose).toHaveBeenCalledOnce();
    expect(made).toEqual([{ preference: 'auto', options: { web: true } }]);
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
});
