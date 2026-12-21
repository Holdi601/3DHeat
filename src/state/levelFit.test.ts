/**
 * A level that does not say which way round it lies, under laps that are turned as they load (`levelFit.ts`): an old
 * scan of a course and old laps lay on each other in mirror image, and do so again the right way round.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const stored = new Map<string, string>();
vi.stubGlobal('localStorage', { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v), removeItem: (k: string) => void stored.delete(k) });

const { FRAME_MARK } = await import('../data/frames');
const { parseGlb } = await import('../data/modelParse');
const { readLaps } = await import('../race/adapters');
const { DEMO_CARS, syntheticLap } = await import('../race/synthetic');
const { fitLevel, fitSteps, turnAsked, turnedLevel, useLevelFit } = await import('./levelFit');
const { useRaceStore } = await import('./raceStore');
const { useStore } = await import('./store');
type ModelLevel = import('../render/level').ModelLevel;

const LAP = syntheticLap(DEMO_CARS[0], { wheels: true }, 'lap');
/** The ground's height: not the same from either side. */
const height = (x: number, z: number) => 3 * Math.sin(x / 90) + 2 * Math.sin(z / 70 + 0.6);

/** The road under the lap as a scan's file: a ribbon either side of the line, in the game's own world (z north) or the right way round. */
function scan(o: { right?: boolean; says?: object; unit?: number; tool?: string; road?: boolean } = {}): ModelLevel {
  const { right = false, says, unit = 0.01, tool = 'heat3d-capture-scan', road = true } = o;
  const { x, z } = LAP.channels;
  const pos: number[] = [];
  const idx: number[] = [];
  const put = (px: number, pz: number) => pos.push(px / unit, height(px, pz) / unit, ((right ? 1 : -1) * pz) / unit);
  for (let i = 0; i < LAP.count; i += 2) {
    const j = Math.min(LAP.count - 1, i + 2);
    const d = Math.hypot(x[j] - x[i], z[j] - z[i]) || 1;
    const [nx, nz] = [(-(z[j] - z[i]) / d) * 6, ((x[j] - x[i]) / d) * 6];
    // Away from any lap: a scan of somewhere else.
    const off = road ? 0 : 5000;
    put(x[i] + nx + off, z[i] + nz);
    put(x[i] - nx + off, z[i] - nz);
    const n = pos.length / 3;
    if (n >= 4) idx.push(...(right ? [n - 4, n - 2, n - 3, n - 3, n - 2, n - 1] : [n - 4, n - 3, n - 2, n - 3, n - 1, n - 2]));
  }
  const [p, k] = [new Float32Array(pos), new Uint32Array(idx)];
  const bin = new Uint8Array(p.byteLength + k.byteLength);
  bin.set(new Uint8Array(p.buffer), 0);
  bin.set(new Uint8Array(k.buffer), p.byteLength);
  const json = JSON.stringify({
    asset: { version: '2.0', generator: tool, ...(says ? { extras: says } : {}) },
    ...(unit !== 1 ? { extras: { unit_metres: unit } } : {}),
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'ground:scan', mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: p.length / 3, type: 'VEC3' }, { bufferView: 1, componentType: 5125, count: k.length, type: 'SCALAR' }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: p.byteLength }, { buffer: 0, byteOffset: p.byteLength, byteLength: k.byteLength }],
    buffers: [{ byteLength: bin.byteLength }],
  });
  const text = new TextEncoder().encode(json.padEnd(Math.ceil(json.length / 4) * 4));
  const out = new ArrayBuffer(28 + text.length + bin.length);
  const dv = new DataView(out);
  [0x46546c67, 2, out.byteLength, text.length, 0x4e4f534a].forEach((v, i) => dv.setUint32(i * 4, v, true));
  new Uint8Array(out).set(text, 20);
  dv.setUint32(20 + text.length, bin.length, true);
  dv.setUint32(24 + text.length, 0x004e4942, true);
  new Uint8Array(out).set(bin, 28 + text.length);
  const m = parseGlb(out);
  return { kind: 'model', name: 'scan.glb', vertices: m.vertices, indices: m.indices, triangles: m.triangles, sourceTriangles: m.triangles, bounds: m.bounds, partNames: m.parts.map((q) => q.name), ...(m.game ? { game: m.game } : {}), ...(m.says ? { says: m.says } : {}), opacity: 1, desaturate: 1, brightness: 1, wireframe: false } as ModelLevel;
}

/** The lap as the game's recorder writes it (z north), or as a later one might, with the mark. */
function laps(marked: boolean, game = 'forza-horizon') {
  const { x, z } = LAP.channels;
  const y = Array.from(x, (v, i) => height(v, z[i]) + 0.3);
  const channels = { ...Object.fromEntries(Object.entries(LAP.channels).map(([k, v]) => [k, Array.from(v)])), y, ...(marked ? {} : { z: Array.from(z, (v) => 0 - v) }) };
  return readLaps(JSON.stringify({ format: 'heat3d-lap', version: 1, game, ...(marked ? { frame: FRAME_MARK } : {}), lap: { seconds: LAP.seconds }, channels }), 'lap.json');
}

/** Metres between the lap and the middle of the road where it starts, on the level now shown. */
const beside = () => {
  const l = useStore.getState().level as ModelLevel;
  const { x, z } = useRaceStore.getState().laps[0].channels;
  return Math.hypot((l.vertices[0] + l.vertices[6]) / 2 - x[0], (l.vertices[2] + l.vertices[8]) / 2 - z[0]);
};
async function open(level: ModelLevel, l = laps(false)) {
  useStore.setState({ level: null, dataset: null });
  useRaceStore.setState({ laps: l, tab: 'race' });
  useStore.getState().setLevel(level);
  await fitLevel();
}

describe('a scan of a course and its laps', () => {
  beforeEach(() => {
    stored.clear();
    useLevelFit.setState({ ask: null });
  });

  it('an old scan under old laps lies under them again, at its true size', async () => {
    const old = scan();
    expect([old.game, old.says]).toEqual([undefined, 'scan']);
    await open(old);
    expect(beside()).toBeLessThan(0.5);
    expect((useStore.getState().level as ModelLevel).game).toBe('forza');
    expect(useLevelFit.getState().ask).toBeNull();
  });

  it('an old scan under a new lap, and a new scan under old and new laps, too', async () => {
    await open(scan(), laps(true));
    expect(beside()).toBeLessThan(0.5);
    const now = scan({ says: { game: 'forza' } });
    expect(now.game).toBe('forza');
    for (const marked of [false, true]) {
      await open(now, laps(marked));
      expect(beside()).toBeLessThan(0.5);
      expect(useStore.getState().level).toBe(now);
    }
    // One that carries the mark is not turned twice.
    await open(scan({ right: true, says: { game: 'forza', frame: FRAME_MARK } }));
    expect(beside()).toBeLessThan(0.5);
  });

  it("another tool's course in metres is found out by the ground alone, and one the right way round stays", async () => {
    await open(scan({ tool: 'someone', unit: 1 }));
    expect(beside()).toBeLessThan(0.5);
    const right = scan({ tool: 'someone', unit: 1, right: true });
    await open(right);
    expect(useStore.getState().level).toBe(right);
    expect(useLevelFit.getState().ask).toBeNull();
  });

  it('where the ground decides nothing, one line asks, and the answer is kept for the file', async () => {
    const other = () => scan({ road: false });
    await open(other());
    expect(useLevelFit.getState().ask).toMatchObject({ game: 'forza', by: { turn: false } });
    const z0 = (useStore.getState().level as ModelLevel).vertices[2];
    // How it looks is changed meanwhile, which asks nothing anew.
    useStore.getState().patchLevel({ opacity: 0.5 });
    await fitLevel();
    turnAsked();
    let l = useStore.getState().level as ModelLevel;
    expect([l.vertices[2], l.opacity, l.game]).toEqual([-z0, 0.5, 'forza']);
    // The same file again: turned at once, and it can be turned back.
    await open(other());
    l = useStore.getState().level as ModelLevel;
    expect(l.vertices[2]).toBe(-z0);
    turnAsked();
    expect((useStore.getState().level as ModelLevel).vertices[2]).toBe(z0);
    await open(other());
    expect((useStore.getState().level as ModelLevel).vertices[2]).toBe(z0);
  });

  it('a level under data of any other game, or one that names its game or carries the mark, is not looked at', async () => {
    for (const [level, l] of [[scan(), laps(false, 'beamng')], [scan({ says: { game: 'beamng' } }), laps(false, 'beamng')], [scan({ says: { frame: FRAME_MARK } }), laps(false)]] as const) {
      await open(level, l);
      expect(useStore.getState().level).toBe(level);
      expect(useLevelFit.getState().ask).toBeNull();
    }
  });
});

describe('a level turned', () => {
  it('keeps its faces outwards, its boxes round its parts and its relief', () => {
    const l = { ...scan({ unit: 1, tool: 'someone' }), partBounds: Float32Array.from([0, 1, 2, 3, 4, 5]), relief: { lowY: 1, highY: 4 } };
    const u = turnedLevel(l, { turn: true, scale: 0.5 });
    expect(Array.from(u.partBounds!)).toEqual([0, 0.5, -2.5, 1.5, 2, -1]);
    expect(u.relief).toMatchObject({ lowY: 0.5, highY: 2 });
    expect(u.bounds.minZ).toBeCloseTo(-l.bounds.maxZ / 2, 4);
    expect([u.indices[1], u.indices[2]]).toEqual([l.indices[2], l.indices[1]]);
  });

  it('is tried a step at a time', () => {
    const { vertices, indices } = scan();
    const steps = fitSteps({ vertices, indices }, new Float32Array(600));
    let n = 0;
    while (!steps.next().done) n++;
    expect(n).toBeGreaterThan(4);
  });
});
