import { describe, expect, it } from 'vitest';
import { applyHints, autoMap, parseHints } from './automap';
import { buildLookFrom } from './ingest';
import { fromWorld, toWorld } from '../match/objectives';
import { parseLevelLayouts } from '../match/levelLayouts';
import { parseLevelChanges } from '../world/levelChanges';
import { FRAME_MARK, levelGame, needsTurn, turnMesh } from './frames';
import { storedNeedsTurn } from './levelLibrary';
import { parseGlb } from './modelParse';
import { readableSummary, SUMMARY_FORMAT, SUMMARY_VERSION } from '../mass/types';

type P3 = [number, number, number];
const round = (v: Iterable<number>) => [...v].map((x) => Math.round(x * 1e4) / 1e4 + 0);
const cross = (a: number[], b: number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const sub = (a: number[], b: number[]) => a.map((v, i) => v - b[i]);
const dot = (a: number[], b: number[]) => a.reduce((s, v, i) => s + v * b[i], 0);

/** A sign in the game's own axes (right-handed, z up): it faces -y, its writing goes along +x, its arrow (the third corner) points right. */
const SIGN: P3[] = [
  [2, 5, 1],
  [2, 5, 2],
  [4, 5, 1.5],
];
const FACES: P3 = [0, -1, 0];

/** The game's axes to a level's as the tool wrote them: right, or in mirror image with the winding turned with it. */
const RIGHT = ([x, y, z]: P3): P3 => [x, z, 0 - y];
const MIRRORED = ([x, y, z]: P3): P3 => [x, z, y];

/** A level: the sign as a mesh of its own, and again placed by a turned node. */
function level(right: boolean, extras: object | undefined, name = 'structure:r6 Testhouse @1'): ArrayBuffer {
  const to = right ? RIGHT : MIRRORED;
  const pos = new Float32Array(SIGN.flatMap(to));
  const nrm = new Float32Array(SIGN.flatMap(() => to(FACES)));
  // Seen from where it faces, counter-clockwise: the arrow's corners in the order that gives.
  const idx = new Uint32Array([0, 2, 1]);
  const [a, b, c] = [...idx].map((i) => [...pos.slice(i * 3, i * 3 + 3)]);
  if (dot(cross(sub(b, a), sub(c, a)), to(FACES)) < 0) idx.set([0, 1, 2]);
  const bin = new Uint8Array(pos.byteLength + nrm.byteLength + idx.byteLength);
  bin.set(new Uint8Array(pos.buffer), 0);
  bin.set(new Uint8Array(nrm.buffer), pos.byteLength);
  bin.set(new Uint8Array(idx.buffer), pos.byteLength + nrm.byteLength);
  // Turned a quarter about up and moved: the same place in the game either way.
  const h = Math.SQRT1_2;
  const json = JSON.stringify({
    asset: { version: '2.0', ...(extras ? { extras: { heat3d: extras } } : {}) },
    scene: 0,
    scenes: [{ nodes: [0, 1] }],
    nodes: [
      { name, mesh: 0 },
      { name, mesh: 0, translation: to([10, 20, 0]), rotation: [0, right ? h : -h, 0, h] },
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2 }] }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: 1, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: 2, componentType: 5125, count: 3, type: 'SCALAR' },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: pos.byteLength },
      { buffer: 0, byteOffset: pos.byteLength, byteLength: nrm.byteLength },
      { buffer: 0, byteOffset: pos.byteLength + nrm.byteLength, byteLength: idx.byteLength },
    ],
    buffers: [{ byteLength: bin.byteLength }],
  });
  const text = new TextEncoder().encode(json.padEnd(json.length + ((4 - (json.length % 4)) % 4)));
  const out = new ArrayBuffer(12 + 8 + text.length + 8 + bin.length);
  const dv = new DataView(out);
  [0x46546c67, 2, out.byteLength, text.length, 0x4e4f534a].forEach((v, i) => dv.setUint32(i * 4, v, true));
  new Uint8Array(out).set(text, 20);
  dv.setUint32(20 + text.length, bin.length, true);
  dv.setUint32(24 + text.length, 0x004e4942, true);
  new Uint8Array(out).set(bin, 28 + text.length);
  return out;
}

const COLUMNS = ['time', 'x', 'y', 'z', 'dirX', 'dirY', 'dirZ', 'player'];
/** A table's mapping: the tool's hints before (in mirror image) or now. */
function mapping(right: boolean, more: object = {}) {
  const hints = parseHints(
    JSON.stringify({
      kind: 'r6-replay',
      columns: { x: 'x', y: 'y', z: 'z', time: 'time', lookMode: 'vector', dirX: 'dirX', dirY: 'dirY', dirZ: 'dirZ' },
      axes: { up: 'z', flipX: false, flipY: right, flipZ: false, scale: 1 },
      ...(right ? { frame: FRAME_MARK } : {}),
      ...more,
    }),
  )!;
  const numeric = COLUMNS.map((c) => c !== 'player');
  return applyHints(autoMap({ columns: COLUMNS, rows: [], numeric } as never), hints, COLUMNS, numeric);
}

const OLD_LEVELS: [string, object | undefined][] = [
  ['one that names its game', { game: 'r6siege', map: 'Testhouse' }],
  ['one from before that', undefined],
];
const NEW_LEVEL = { game: 'r6siege', map: 'Testhouse', frame: FRAME_MARK };

describe('a table and its level, old and new', () => {
  // A player two metres in front of the sign, looking at it, with the arrow's corner to the right.
  const player: P3 = [3, 3, 1.5];
  const looks: P3 = [0, 1, 0];

  for (const tableRight of [false, true])
    for (const [say, extras, levelRight] of [...OLD_LEVELS.map(([s, e]) => [s, e, false] as const), ['a new one', NEW_LEVEL, true] as const])
      it(`${tableRight ? 'a new' : 'an old'} table on ${say}: the player reads the sign the right way round`, () => {
        const m = mapping(tableRight);
        const mesh = parseGlb(level(levelRight, extras));
        const v = (i: number) => [...mesh.vertices.slice(i * 6, i * 6 + 3)];
        const n = (i: number) => [...mesh.vertices.slice(i * 6 + 3, i * 6 + 6)];
        const eye = toWorld(player, m.axes);
        expect(round(eye)).toEqual([3, 1.5, -3]);
        // East is +x, north -z: what lies north of the player in the game does here.
        for (let i = 0; i < 3; i++) expect(round(v(i))).toEqual(round(RIGHT(SIGN[i])));
        const { yaw } = buildLookFrom(m, 1, { dirX: [looks[0]], dirY: [looks[1]], dirZ: [looks[2]] } as never);
        const ahead = [Math.sin(yaw![0]), 0, -Math.cos(yaw![0])];
        const mid = [0, 1, 2].reduce((s, k) => s.map((x, j) => x + v(k)[j] / 3), [0, 0, 0]);
        // Looked at, facing the player, its arrow to the right, its triangles showing their front.
        expect(dot(sub(mid, eye), ahead)).toBeGreaterThan(1.9);
        expect(dot(n(0), ahead)).toBeCloseTo(-1);
        const rightHand = cross(ahead, [0, 1, 0]);
        expect(dot(sub(v(2), v(0)), rightHand)).toBeCloseTo(2);
        for (let t = 0; t < mesh.indices.length; t += 3) {
          const [a, b, c] = [0, 1, 2].map((k) => mesh.indices[t + k]);
          expect(dot(cross(sub(v(b), v(a)), sub(v(c), v(a))), n(a))).toBeGreaterThan(0);
        }
        // The placed one: a quarter turn to the left as the game counts it, moved.
        const placed = SIGN.map(([x, y, z]) => [10 - y, 20 + x, z] as P3);
        for (let i = 0; i < 3; i++) expect(round(v(3 + i))).toEqual(round(RIGHT(placed[i])));
        expect([mesh.bounds.minZ, mesh.bounds.maxZ].map((x) => Math.round(x))).toEqual([-24, -5]);
      });

  it('old and new tables loaded together share one mapping, and go back to the same places in the file', () => {
    const [a, b] = [mapping(false), mapping(true)];
    expect(a.axes).toEqual(b.axes);
    expect(a.axes.game).toBe('r6');
    for (const m of [a, b]) expect(round(fromWorld(toWorld([7, -8, 9], m.axes), m.axes))).toEqual([7, -8, 9]);
  });

  it('nothing is turned twice: hints read, written and read again stay', () => {
    const once = parseHints(JSON.stringify({ kind: 'r6-replay', axes: { up: 'z' } }))!;
    expect(once).toMatchObject({ frame: FRAME_MARK, axes: { up: 'z', flipY: true } });
    expect(parseHints(JSON.stringify(once))).toEqual(once);
    // The other moving objects' table never said its axes: its height is z too.
    expect(parseHints(JSON.stringify({ kind: 'r6-replay-entities' }))!.axes).toEqual({ up: 'z', flipY: true });
    expect(parseHints(JSON.stringify({ kind: 'r6-replay-entities', frame: FRAME_MARK, axes: { up: 'z', flipY: true } }))!.axes).toEqual({ up: 'z', flipY: true });
  });

  it('other games are left as they are', () => {
    for (const kind of ['cs2-demo', 'wt-replay', 'dota-replay', undefined]) {
      const h = { ...(kind ? { kind } : {}), axes: { up: 'z', flipY: false } };
      expect(parseHints(JSON.stringify(h))).toEqual(h);
    }
    const mesh = parseGlb(level(true, { game: 'cs2' }, 'structure:walls'));
    expect(round(mesh.vertices.slice(0, 3))).toEqual(round(RIGHT(SIGN[0])));
    expect(needsTurn('cs2', undefined)).toBe(false);
  });
});

describe('Arma Reforger', () => {
  // Its worlds in the engine's axes: x east, y up, z north, which is the mirror image of the viewer's.
  const file = (right: boolean) => {
    const says = { game: 'arma-reforger', world: 'Eden', format: 3, ...(right ? { frame: FRAME_MARK } : {}) };
    const b = level(right, says, 'structure:sign');
    // It says so in the file's own `asset.extras`.
    const view = new DataView(b);
    const n = view.getUint32(12, true);
    const text = new TextDecoder().decode(new Uint8Array(b, 20, n));
    const said = `"extras":{"heat3d":${JSON.stringify(says)}}`;
    expect(text).toContain(said);
    new Uint8Array(b, 20, n).set(new TextEncoder().encode(text.replace(said, `"extras":${JSON.stringify(says)}`).padEnd(n)));
    return b;
  };

  it('an old level and a new one are the same, faces outwards', () => {
    const [a, b] = [parseGlb(file(false)), parseGlb(file(true))];
    expect([a.game, b.game]).toEqual(['arma-reforger', 'arma-reforger']);
    expect(round(a.vertices)).toEqual(round(b.vertices));
    expect([...a.indices]).toEqual([...b.indices]);
  });

  it('is known by every name its files use; Arma 3 is another game', () => {
    expect(['arma-reforger', 'Arma Reforger', 'arma-reforger:Eden', 'reforger'].map((n) => needsTurn(n, undefined))).toEqual([true, true, true, true]);
    expect(['arma3', 'Arma 3', 'arma'].map((n) => needsTurn(n, undefined))).toEqual([false, false, false]);
  });
});

describe('what goes with a level', () => {
  const row = (z: number, heading: number) => ({ type: 'objective', position: [1, 0, z], heading });
  const layouts = (right: boolean) => ({
    format: '3dheat-layouts',
    version: 1,
    game: 'r6siege',
    level: 'Testhouse',
    ...(right ? { frame: FRAME_MARK } : {}),
    layouts: [
      {
        id: 'bomb',
        name: 'Bomb',
        mode: 'bomb',
        objectives: [row(right ? -4 : 4, right ? -30 : 30)],
        zones: [{ type: 'play_area', points: [[0, 0, 0], [5, 0, 0], [5, 0, right ? -6 : 6]] }],
        spawns: [{ type: 'spawn', position: [2, 0, right ? -9 : 9], heading: right ? 150 : 30 }],
      },
    ],
  });

  it('a layouts file, old and new, puts sites, areas and spawns in the same places, facing the same way', () => {
    const [a, b] = [parseLevelLayouts(layouts(false))!, parseLevelLayouts(layouts(true))!];
    expect(JSON.parse(JSON.stringify(a.layouts))).toEqual(JSON.parse(JSON.stringify(b.layouts)));
    expect(a.layouts[0].objectives.find((o) => o.type === 'objective')!.position).toEqual([1, 0, -4]);
    const other = parseLevelLayouts({ ...layouts(false), game: 'battlefield-4' })!;
    expect(other.layouts[0].objectives.find((o) => o.type === 'objective')!.position).toEqual([1, 0, 4]);
  });

  it('holes, reinforcements and barricades lie in the wall they are on: a hole left of a door stays left of it', () => {
    // The game's quaternion lays the panel's own x along the wall and its y upwards.
    const c = parseLevelChanges(
      {
        format: 'heat3d-level-changes',
        rounds: [
          {
            round: 1,
            changes: [
              { t: 1, kind: 'fit', id: 0, what: 'wall', p: [3, 5, 0], q: [Math.SQRT1_2, 0, 0, Math.SQRT1_2], size: [-1, 0, 1, 3], player: 'A' },
              { t: 2, kind: 'hole', p: [2.5, 5, 1.5], r: 0.2, fit: 0 },
              { t: 3, kind: 'hole', p: [2.2, 5, 1.2], r: 0.1, part: '7' },
            ],
          },
        ],
      },
      'm',
    )!;
    const f = c.rounds[0].fits[0];
    const m = mapping(false);
    expect(round(f.p)).toEqual(round(toWorld([3, 5, 0], m.axes)));
    expect(round(Array.from(f.holes[0].p))).toEqual(round(toWorld([2.5, 5, 1.5], m.axes)));
    expect(round(Array.from(c.rounds[0].parts.get('7')![0].p))).toEqual(round(toWorld([2.2, 5, 1.2], m.axes)));
    // In front of it, looking north: the hole is to the left of the panel's middle, and it stands upright.
    expect(f.holes[0].p[0] - f.p[0]).toBeCloseTo(-0.5);
    expect(round(f.up)).toEqual([0, 1, 0]);
  });

  it('a level kept in the browser is turned once: by its game, or its name where it was saved without one', () => {
    expect(storedNeedsTurn({ name: 'x', game: 'r6siege:1:Testhouse' })).toBe(true);
    expect(storedNeedsTurn({ name: 'r6_Testhouse' })).toBe(true);
    expect(storedNeedsTurn({ name: 'r6_Testhouse', game: 'r6siege:1:Testhouse', frame: FRAME_MARK })).toBe(false);
    expect(storedNeedsTurn({ name: 'de_test', game: 'cs2:de_test' })).toBe(false);
    expect([levelGame('r6_Testhouse'), levelGame('any', ['ground:r6 Testhouse @1']), levelGame('de_r6_like', ['ground'])]).toEqual(['r6', 'r6', null]);
  });

  it('turning a mesh twice gives it back', () => {
    const v = Float32Array.from([1, 2, 3, 0, 0, 1, 4, 5, 6, 0, 0, 1, 7, 8, 1, 0, 0, 1]);
    const i = Uint32Array.from([0, 1, 2]);
    const [v2, i2] = [v.slice(), i.slice()];
    turnMesh(v2, i2);
    expect([v2[2], v2[5], [...i2]]).toEqual([-3, -1, [0, 2, 1]]);
    turnMesh(v2, i2);
    expect([v2, i2]).toEqual([v, i]);
  });
});

describe('a match summary kept from before', () => {
  const s = (more: object) => ({ format: SUMMARY_FORMAT, version: SUMMARY_VERSION, ...more });
  it('is worked out again for a game that was in mirror image, and kept for the others', () => {
    expect(readableSummary(s({ game: 'r6siege' }))).toBe(false);
    expect(readableSummary(s({ game: 'r6siege', frame: FRAME_MARK }))).toBe(true);
    expect(readableSummary(s({ game: 'cs2' }))).toBe(true);
    expect(readableSummary(s({ game: 'cs2', version: 1 }))).toBe(false);
    expect(readableSummary(null)).toBe(false);
  });
});
