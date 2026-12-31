import { describe, expect, it } from 'vitest';
import { CUBE_STRIDE } from '../../data/tracks';
import { rowReader } from '../../data/packed';
import { MotionModel } from '../../figures/motion';
import { VertexBuffer } from '../../race/geometry';
import type { AttributeColumn, Dataset, FilterSpec } from '../../state/types';
import { ballAlpha, eventsSteps, HIT_LOOK, KILL_LOOK, ROUND_LOOK, WeaponLayer } from '../weapons';
import { shaderFunctions } from '../shaderRun';
import { EV_FIREBALL, EV_HIT, EV_ROUND, EVENT_F32, EVENT_GLSL_VS, EVENT_PART, EVENT_VERTS, EVENT_WGSL, eventRange, hasEvents, type TrackEvents } from './events';
import { gpuTrackStore, type GpuTrackStore } from './store';
import { isShown, trackVisibility } from './visibility';

/**
 * Hits and kills where the graphics card places the units (2026-12-31: from 3,000 units on they were not drawn, without
 * a word): the same flash, explosion and inferred rounds as the weapons layer draws for smaller loads. All synthetic.
 */

interface Row { p: number; t: number; ev: string; other?: string; x: number; y?: number; z?: number; s?: number }

function table(list: Row[], labels: string[], team: number[], sessions = 0): Dataset {
  const rows = [...list].sort((a, b) => a.t - b.t);
  const n = rows.length;
  const cat = (name: string, f: (r: Row) => string): AttributeColumn => {
    const values = rows.map(f);
    const c = [...new Set(values)];
    return { name, kind: 'category', data: Uint32Array.from(values.map((x) => c.indexOf(x))), min: 0, max: c.length - 1, categories: c } as AttributeColumn;
  };
  return {
    id: 'x', name: 'x', count: n,
    px: Float32Array.from(rows, (r) => r.x), py: Float32Array.from(rows, (r) => r.y ?? 0), pz: Float32Array.from(rows, (r) => r.z ?? 0),
    time: Float32Array.from(rows, (r) => r.t), personId: Uint32Array.from(rows, (r) => r.p),
    personLabels: labels, personShared: null, personTeam: Uint16Array.from(team), teamLabels: ['red', 'blue'], personSlot: null, teamSizes: null,
    sessionId: sessions ? Uint32Array.from(rows, (r) => r.s ?? 0) : null, sessionLabels: Array.from({ length: Math.max(1, sessions) }, (_, i) => `m${i}`), lifetime: null,
    yaw: new Float32Array(n), pitch: new Float32Array(n), timeSorted: true,
    bounds: { minX: -2e4, minY: 0, minZ: -2e4, maxX: 2e4, maxY: 2000, maxZ: 2e4 }, timeRange: [rows[0].t, rows[n - 1].t],
    attrs: [cat('event', (r) => r.ev), cat('other', (r) => r.other ?? ''), cat('type', () => 'Tank')],
  } as unknown as Dataset;
}

/** Three tanks: the first drives along x at 10 m/s and is hit at 10 s and killed at 20 s by the second, 500 m off; the third looks on. */
function duel(): Dataset {
  const list: Row[] = [];
  for (let t = 0; t <= 40; t++) list.push({ p: 0, t, ev: 'position', x: 10 * t }, { p: 1, t, ev: 'position', x: 100, z: 500 }, { p: 2, t, ev: 'position', x: -300 });
  list.push({ p: 0, t: 10, ev: 'hit', other: 'b', x: 100 }, { p: 0, t: 20, ev: 'death', other: 'b', x: 200 });
  return table(list, ['a', 'b', 'c'], [0, 1, 1]);
}

const of = (e: TrackEvents, kind: number) => Array.from({ length: e.count }, (_, i) => Array.from(e.data.subarray(i * EVENT_F32, (i + 1) * EVENT_F32))).filter((r) => r[8] === kind);
const storeOf = (d: Dataset) => gpuTrackStore(d, { maxKeys: 1e9 })!;
/** The shader with its vertex number as a float and the bits asked of the test: what the runner can hand over. */
const PLACE = EVENT_GLSL_VS.replace('vec4 place(uint vid) {', 'vec4 place(float number) {\n  uint vid = uint(number);').replace(/bool SHOWN\(uint i\) \{[^}]*\}/, 'bool SHOWN(uint i) { return bitOf(float(i)) > 0.5; }');
const EYE = [150, 400, -900];

/** What the vertex shader puts on the screen at `t`: a point, colour and alpha a vertex. */
function drawn(s: GpuTrackStore, t: number, o: { visible?: Uint32Array | null; scope?: number } = {}): number[][] {
  const out: number[][] = [];
  const e = s.events!;
  const [first, n] = eventRange(e, t);
  for (let i = first; i < first + n; i++) {
    const r = Array.from(e.data.subarray(i * EVENT_F32, (i + 1) * EVENT_F32));
    const call = shaderFunctions(
      PLACE, 'glsl',
      { eo: r.slice(0, 4), ee: r.slice(4, 8), ek: r.slice(8, 12), uCam: [...EYE, t], uPx: [800, 0, 0, 0], uLod: [1, 1, 0, 0], uScope: o.scope ?? -1, NONE: [2, 2, 2, 1] },
      {
        distance: (a, b) => [Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])],
        bitOf: (k) => [isShown(o.visible ?? null, k[0]) ? 1 : 0],
        EMIT: (p, c) => {
          out.push([...p, ...c]);
          return [...p, 1];
        },
      },
    );
    for (let v = 0; v < EVENT_VERTS; v++) call('place', v);
  }
  return out;
}

/** What the weapons layer draws at `t` for a smaller load. */
function layer(d: Dataset, t: number, personShown?: (p: number) => boolean): VertexBuffer {
  const out = new VertexBuffer();
  const w = new WeaponLayer();
  const px = (x: number, y: number, z: number) => Math.hypot(x - EYE[0], y - EYE[1], z - EYE[2]) / 800;
  const view = { t, session: -1, eye: EYE as [number, number, number], pixelSize: px, motion: MotionModel.of(d), kindOfRow: () => null, colorOfPerson: () => [1, 1, 1] as [number, number, number], personShown };
  for (let i = 0; i < 40 && w.build(d, view, { cubes: new Float32Array(0), stride: CUBE_STRIDE, count: 0, rows: new Int32Array(0), kinds: [] }, out) === 0; i++) out.reset();
  return out;
}
const middle = (p: number[][]) => [0, 1, 2].map((k) => (Math.min(...p.map((v) => v[k])) + Math.max(...p.map((v) => v[k]))) / 2);
const points = (b: VertexBuffer) => Array.from({ length: b.count }, (_, i) => Array.from(b.data.subarray(i * 7, i * 7 + 7)));

describe('hits and kills in a crowd', () => {
  it('are in the store: a flash going with the unit hit, an explosion where it died, dashed rounds from who fired', () => {
    const s = storeOf(duel());
    const [hit] = of(s.events!, EV_HIT);
    expect(hit[0]).toBeCloseTo(100, 0);
    expect(hit[3]).toBeCloseTo(10);
    expect(hit[4]).toBeCloseTo(100 + 10 * HIT_LOOK.seconds, 0);
    expect(hit[9]).toBeCloseTo(HIT_LOOK.vehicle.r);
    const [kill] = of(s.events!, EV_FIREBALL);
    expect(kill[0]).toBeCloseTo(200, 0);
    expect([kill[7], kill[9]]).toEqual([KILL_LOOK.seconds, KILL_LOOK.r]);
    const rounds = of(s.events!, EV_ROUND);
    expect(rounds.length).toBe(2 * ROUND_LOOK.rounds);
    for (const r of rounds) {
      expect([r[0], r[2]].map(Math.round)).toEqual([100, 500]);
      expect(r[9]).toBe(s.trackOf[1] + 1);
    }
    // Each of them names who it struck.
    for (const r of [hit, kill, ...rounds]) expect(r[11]).toBe(s.trackOf[0] + 1);
  });

  it('are drawn where and as the weapons layer draws them for smaller loads', () => {
    const d = duel();
    const s = storeOf(d);
    for (const t of [9.9, 10.1, 10.4, 20.1, 21]) {
      const want = points(layer(d, t));
      const got = drawn(s, t);
      expect(got.length, `${t}`).toBeGreaterThan(0);
      expect(want.length, `${t}`).toBeGreaterThan(0);
      const [a, b] = [middle(want), middle(got)];
      for (let k = 0; k < 3; k++) expect(Math.abs(a[k] - b[k]), `${t} ${k}`).toBeLessThan(6);
      const alpha = (p: number[][]) => Math.max(...p.map((v) => v[6]));
      // A ball of triangles is seen through twice, its front and its back; the crowd's is one disc.
      expect(alpha(want), `${t}`).toBeCloseTo(t < 10 ? alpha(got) : ballAlpha(alpha(got)), 2);
      const wide = (p: number[][]) => Math.max(...[0, 1, 2].map((k) => Math.max(...p.map((v) => v[k])) - Math.min(...p.map((v) => v[k]))));
      expect(wide(got) / wide(want), `${t}`).toBeGreaterThan(0.75);
      expect(wide(got) / wide(want), `${t}`).toBeLessThan(1.45);
    }
  });

  it('are gone when their time is over, and there again when the time is wound back', () => {
    const s = storeOf(duel());
    expect(drawn(s, 9)).toEqual([]);
    expect(drawn(s, 11)).toEqual([]);
    expect(drawn(s, 24)).toEqual([]);
    expect(drawn(s, 10.1).length).toBeGreaterThan(0);
  });

  it('go with the unit they struck: a side switched off, a side or a player filtered out', () => {
    const d = duel();
    const s = storeOf(d);
    const red: FilterSpec = { kind: 'teams', allowed: [0] };
    const cases: [string, Record<number, boolean>, FilterSpec[], boolean][] = [
      ['all', {}, [], true],
      ['red off', { 0: false }, [], false],
      ['only red', {}, [red], true],
      ['only the onlooker', {}, [{ kind: 'persons', allowed: [2] }], false],
    ];
    for (const [name, team, filters, shown] of cases) {
      const visible = trackVisibility(s, d, team, filters);
      expect(drawn(s, 10.3, { visible }).length > 0, name).toBe(shown);
      expect(drawn(s, 20.3, { visible }).length > 0, name).toBe(shown);
      const person = (p: number) => isShown(visible, s.trackOf[p]);
      expect(points(layer(d, 10.3, person)).length > 0, `${name}, a smaller load`).toBe(shown);
    }
    // The shooter filtered out: the unit is hit, no round comes out of nowhere.
    const alone = trackVisibility(s, d, {}, [red]);
    expect(drawn(s, 9.9, { visible: null }).length).toBeGreaterThan(0);
    expect(drawn(s, 9.9, { visible: alone })).toEqual([]);
  });

  it('keep to the switches: with neither shots nor explosions the flash on the unit hit stays, as on smaller loads', () => {
    const s = storeOf(duel());
    const at = (t: number, part: keyof typeof EVENT_PART) => drawn(s, t, { scope: -1 + EVENT_PART[part] }).length > 0;
    expect((['all', 'shots', 'explosions', 'none'] as const).map((p) => at(10.3, p))).toEqual([true, true, true, true]);
    expect((['all', 'shots', 'explosions', 'none'] as const).map((p) => at(20.3, p))).toEqual([true, false, true, false]);
    expect((['all', 'shots', 'explosions', 'none'] as const).map((p) => at(9.9, p))).toEqual([true, true, false, false]);
  });

  it('are of the match shown, with matches played together, and find the player of that match', () => {
    const list: Row[] = [];
    for (const s of [0, 1]) {
      for (let t = 0; t <= 30; t += 2) list.push({ p: 2 * s, s, t, ev: 'position', x: 0, z: 1000 * s }, { p: 2 * s + 1, s, t, ev: 'position', x: 300, z: 1000 * s });
      list.push({ p: 2 * s, s, t: 10, ev: 'hit', other: 'Medic', x: 0, z: 1000 * s });
    }
    const s = storeOf(table(list, ['a #1', 'Medic #1', 'a #2', 'Medic #2'], [0, 1, 0, 1], 2));
    for (const r of of(s.events!, EV_ROUND)) expect(r[2]).toBeCloseTo(1000 * r[10], 0);
    expect(of(s.events!, EV_HIT).map((r) => r[10]).sort()).toEqual([0, 1]);
    const z = (scope: number) => new Set(drawn(s, 10.2, { scope }).map((v) => Math.round(v[2] / 1000)));
    expect([...z(0)]).toEqual([0]);
    expect([...z(1)]).toEqual([1]);
    expect(z(-1).size).toBe(2);
  });

  it('have their columns read for a table that has nothing but hits', () => {
    const d = duel();
    expect(hasEvents(d)).toBe(true);
    expect(rowReader(d.attrs[0])(0)).toBe(0);
  });

  it('are drawn by both shaders from one source', () => {
    for (const sh of [EVENT_WGSL, EVENT_GLSL_VS]) {
      expect(sh).not.toMatch(/undefined|NaN|\[object/);
      expect(sh).toContain('SHOWN(');
    }
  });
});

describe('fifty thousand units of a few names', () => {
  it('are looked up without going through every one for each: no step holds a frame', () => {
    const N = 60_000;
    const roles = ['Rifleman', 'Medic', 'Leader'];
    const list: Row[] = [];
    for (let p = 0; p < N; p++) list.push({ p, t: p % 7, ev: 'position', x: p });
    for (let p = 0; p < N; p += 3) list.push({ p, t: 8, ev: 'hit', other: roles[p % 2], x: p });
    // Looked up, not searched for: the names alone were 600 million comparisons in one step. Counted, as a clock tells
    // more of what else the PC does.
    let read = 0;
    const names = new Proxy(Array.from({ length: N }, (_, p) => `${roles[p % 3]} #${p}`), { get: (a, k, own) => (typeof k === 'string' && /^\d/.test(k) && read++, Reflect.get(a, k, own)) });
    const d = table(list, names, new Array(N).fill(0));
    const g = eventsSteps(d, 1, () => null);
    let steps = 0;
    let struck = 0;
    for (;;) {
      const r = g.next();
      steps++;
      if (r.done) {
        struck = r.value.struck.length;
        break;
      }
    }
    expect(struck).toBe(N / 3);
    expect(steps).toBeGreaterThan(15);
    expect(read).toBeGreaterThan(0);
    expect(read).toBeLessThan(10 * N);
  });
});
