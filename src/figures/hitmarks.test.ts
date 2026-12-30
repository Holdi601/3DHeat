import { describe, expect, it } from 'vitest';
import { VertexBuffer, type Vec3 } from '../race/geometry';
import type { Dataset } from '../state/types';
import { explosiveAmmo, OUTCOMES, type Outcome } from '../vehicle/hits';
import { OUTCOME_COLOURS } from '../vehicle/scene';
import { finish, newKit } from './kit';
import { FALLBACK_CALIBRE_MM, HitMarkLayer, holeRadius, markRadius, indexByUnit, lastAtOrBefore, Look, lookOf, placeOnFigure, raiseWithGun, retarget, type HitMarks, type MarkPose, type MarkView } from './hitmarks';
import { fitScale, HitPart, snapToFigure, SNAP_STRIDE } from './snap';
import { CATALOG } from './catalog';
import { turretOf } from './turret';
import { withGroup } from './hitShow';

/** Marks on units standing at x = 10 * person, facing +x, on their roofs: [time, person, outcome, killing, session]. */
function marks(list: [number, number, Outcome, boolean, number][]): HitMarks {
  const n = list.length;
  const normal = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) normal[i * 3 + 1] = 1;
  const m: HitMarks = {
    count: n,
    time: Float64Array.from(list, (m) => m[0]),
    person: Int32Array.from(list, (m) => m[1]),
    session: Int32Array.from(list, (m) => m[4]),
    local: new Float32Array(n * 3).fill(0.5),
    normal,
    dir: new Float32Array(n * 3).fill(NaN),
    calibre: new Float32Array(n).fill(120),
    outcome: Uint8Array.from(list, (m) => OUTCOMES.indexOf(m[2])),
    explosive: new Uint8Array(n),
    kill: Uint8Array.from(list, (m) => (m[3] ? 1 : 0)),
    body: new Uint8Array(n),
    look: Uint8Array.from(list, (m) => lookOf(m[2], 1)),
    turret: new Float32Array(n * 3).fill(NaN),
    yawHit: new Float32Array(n).fill(NaN),
    hit: Int32Array.from(list, (_, i) => 100 + i),
    row: new Int32Array(n).fill(-1),
    vehicle: new Int32Array(n),
    vehicles: [{ figure: '', marks: [], done: true, asked: true }],
    persons: new Int32Array(0),
    start: new Int32Array(1),
    marks: new Int32Array(0),
    largest: new Float32Array(0),
    scale: 1,
    scaleAsked: true,
  };
  indexByUnit(m);
  return m;
}

function view(t: number, seconds: number, session = -1, float = false, look: { units?: number; markScale?: number; poseScale?: number } = {}): MarkView {
  return {
    t,
    seconds,
    float,
    session,
    eye: [0, 50, 200],
    pixelSize: () => 0.001,
    units: look.units ?? 1,
    markScale: look.markScale ?? 1,
    dataset: { attrs: [], count: 0 } as unknown as Dataset,
    poseOf: (p: number, _b: number, o: MarkPose) => {
      if (p < 0) return false;
      o.x = 10 * p;
      o.y = 0;
      o.z = 0;
      o.f[0] = 1;
      o.f[1] = 0;
      o.f[2] = 0;
      o.u[0] = 0;
      o.u[1] = 1;
      o.u[2] = 0;
      o.row = -1;
      if (look.poseScale !== undefined) o.scale = look.poseScale;
      return true;
    },
  };
}

/** The distinct colours of a buffer's vertices, r g b rounded, with the most opaque alpha of each. */
function colours(b: VertexBuffer): Map<string, number> {
  const out = new Map<string, number>();
  for (let i = 0; i < b.count; i++) {
    const o = i * 7;
    const k = [b.data[o + 3], b.data[o + 4], b.data[o + 5]].map((v) => v.toFixed(2)).join(',');
    out.set(k, Math.max(out.get(k) ?? 0, b.data[o + 6]));
  }
  return out;
}

const key = (c: readonly number[]) => c.map((v) => v.toFixed(2)).join(',');

describe('hit marks', () => {
  it('finds the last mark at or before a time', () => {
    const t = Float64Array.of(1, 2, 2, 5);
    expect(lastAtOrBefore(t, 4, 0.5)).toBe(-1);
    expect(lastAtOrBefore(t, 4, 2)).toBe(2);
    expect(lastAtOrBefore(t, 4, 9)).toBe(3);
  });

  it('looks like what the hit did', () => {
    expect(lookOf('damage', 1)).toBe(Look.Hole);
    expect(lookOf('kill', NaN)).toBe(Look.Hole);
    expect(lookOf('nodamage', 0.9)).toBe(Look.Splash);
    expect(lookOf('nodamage', 0.2)).toBe(Look.Gouge);
    expect(lookOf('nodamage', NaN)).toBe(Look.Splash);
    expect(lookOf('hit', 1)).toBe(Look.Bullet);
    // An explosive round's blast, whatever it did; armour piercing ones, filled or not, by what they did.
    expect(lookOf('nodamage', 0.2, true)).toBe(Look.Scorch);
    expect(lookOf('kill', 1, explosiveAmmo('HEAT-FS'))).toBe(Look.Scorch);
    for (const e of ['explosive', 'HE', 'HESH', 'HEAT', 'SAPHEI', 'ATGM']) expect(explosiveAmmo(e)).toBe(true);
    for (const k of ['kinetic', 'APFSDS', 'APDS', 'APHE', 'APCBC', 'HVAP', '', null]) expect(explosiveAmmo(k)).toBe(false);
    // Sized by the calibre: a 120 mm hole is ten times a 12 mm one, and its radius is half the calibre.
    expect(holeRadius(120, 0) / holeRadius(12, 0)).toBeCloseTo(10, 5);
    expect(holeRadius(406, 2)).toBeCloseTo(0.203, 6);
    expect(holeRadius(5.56, 0)).toBeCloseTo(0.00278, 6);
    // Not known: the documented fallback by what was hit.
    expect(holeRadius(NaN, 1)).toBeCloseTo(FALLBACK_CALIBRE_MM[1] / 2000, 6);
    expect(holeRadius(0, 2)).toBeCloseTo(FALLBACK_CALIBRE_MM[2] / 2000, 6);
    expect(holeRadius(NaN, 1)).toBeLessThan(holeRadius(NaN, 0));
  });

  it("sizes a mark by its calibre at true scale, the same for every member whatever figure it sits on", () => {
    // A 152 mm shell on a ship, a World of Warships table (15 m a unit).
    const units = 1 / 15;
    expect(markRadius(152, 2, units)).toBeCloseTo(0.076 / 15, 8);
    // This viewer's own scale, within its bounds.
    expect(markRadius(152, 2, units, 3)).toBeCloseTo(3 * markRadius(152, 2, units), 8);
    expect(markRadius(152, 2, units, 1000)).toBeCloseTo(20 * markRadius(152, 2, units), 8);
    expect(markRadius(152, 2, units, 0.01)).toBeCloseTo(0.25 * markRadius(152, 2, units), 8);
    const m = marks([[1, 0, 'damage', false, -1]]);
    m.calibre[0] = 152;
    m.body[0] = 2;
    const drawn = (look: { markScale?: number; poseScale?: number }) => {
      const layer = new HitMarkLayer();
      const out = new VertexBuffer();
      expect(layer.build(m, { ...view(10, Infinity, -1, false, { units, ...look }), pixelSize: () => 1e-6 }, out)).toBe(1);
      return layer.drawn.radius[0];
    };
    // Host with the model pack at true size; a member on a stand-in drawn 100 times larger to stay on screen
    // (or at another figure-size setting): the same mark. Native and web engines both draw this layer.
    const host = drawn({ poseScale: 1 });
    expect(drawn({ poseScale: 100 })).toBeCloseTo(host, 9);
    expect(drawn({ poseScale: 0.4 })).toBeCloseTo(host, 9);
    // The hole is the calibre; the ring round it (2.75 times) is what the pointer picks.
    expect(host).toBeCloseTo(markRadius(152, 2, units) * 2.75, 9);
    // Scaled only by the viewer's own setting.
    expect(drawn({ poseScale: 100, markScale: 2 })).toBeCloseTo(host * 2, 9);
  });

  it("draws an explosive round's blast wider than a kinetic round's splash of the same calibre", () => {
    const m = marks([
      [1, 0, 'nodamage', false, -1],
      [1, 1, 'nodamage', false, -1],
    ]);
    m.explosive[1] = 1;
    m.look[1] = Look.Scorch;
    const layer = new HitMarkLayer();
    const out = new VertexBuffer();
    expect(layer.build(m, view(10, Infinity), out)).toBe(2);
    expect(Array.from(layer.drawn.hit.subarray(0, 2))).toEqual([100, 101]);
    expect(layer.drawn.radius[1]).toBeGreaterThan(layer.drawn.radius[0] * 1.8);
    expect(colours(out).has(key(OUTCOME_COLOURS.nodamage))).toBe(true);
  });

  it('leaves the hits on the unit for as long as it is there, newest first, ringed in their outcome colours', () => {
    const m = marks([
      [1, 0, 'damage', false, -1],
      [8, 1, 'critical', false, -1],
      [9, 2, 'nodamage', false, -1],
      [12, 1, 'hit', false, -1],
    ]);
    const layer = new HitMarkLayer();
    const out = new VertexBuffer();
    expect(layer.build(m, view(10, Infinity), out)).toBe(3);
    // The nearest unit's first (unit 0, then 1, then 2); the one at 12 s is still to come.
    expect(Array.from(layer.drawn.hit.subarray(0, 3))).toEqual([100, 101, 102]);
    const c = colours(out);
    expect(c.has(key(OUTCOME_COLOURS.critical))).toBe(true);
    expect(c.has(key(OUTCOME_COLOURS.damage))).toBe(true);
    // On the roof of unit 2 (x = 20, half a metre up), a little nearer the eye.
    expect(layer.drawn.xyz[6]).toBeCloseTo(20.5, 2);
    expect(layer.drawn.xyz[7]).toBeGreaterThan(0.5);
    expect(layer.drawn.xyz[7]).toBeLessThan(0.6);
    // In a 5 s window only the two newest.
    out.reset();
    expect(layer.build(m, view(10, 5), out)).toBe(2);
  });

  it('fades a mark at the end of a set time, and draws the floating marker of a fresh killing shot', () => {
    const m = marks([[0, 0, 'kill', true, -1]]);
    const layer = new HitMarkLayer();
    const out = new VertexBuffer();
    layer.build(m, view(1, 10), out);
    const fresh = colours(out).get(key(OUTCOME_COLOURS.kill))!;
    out.reset();
    layer.build(m, view(9.5, 10), out);
    expect(colours(out).get(key(OUTCOME_COLOURS.kill))!).toBeLessThan(fresh);
    out.reset();
    expect(layer.build(m, view(11, 10), out)).toBe(0);
    out.reset();
    layer.build(m, view(1, Infinity, -1, true), out);
    // The floating marker's white ring round the killing shot.
    expect([...colours(out).keys()].some((k) => k.startsWith('1.60'))).toBe(true);
  });

  it('keeps to the round shown and to units that are drawn', () => {
    const m = marks([
      [1, 0, 'hit', false, 0],
      [2, 1, 'hit', false, 1],
      [3, -1, 'hit', false, 1],
    ]);
    const layer = new HitMarkLayer();
    const out = new VertexBuffer();
    expect(layer.build(m, view(5, 10, 1), out)).toBe(1);
    expect(layer.drawn.hit[0]).toBe(101);
    out.reset();
    expect(layer.build(m, view(5, 10), out)).toBe(2);
  });

  it('leaves out the outcomes the viewer took out ("Show hits that"), an unknown one always drawn', () => {
    const m = marks([
      [1, 0, 'kill', true, -1],
      [2, 1, 'nodamage', false, -1],
      [3, 2, 'hit', false, -1],
    ]);
    const layer = new HitMarkLayer();
    const out = new VertexBuffer();
    expect(layer.build(m, view(5, 10), out)).toBe(3);
    out.reset();
    expect(layer.build(m, { ...view(5, 10), hide: withGroup(withGroup(0, 'nothing', false), 'killed', false) }, out)).toBe(1);
  });

  /** Frames until every mark has come in. */
  const settled = (layer: HitMarkLayer, m: HitMarks, v: MarkView) => {
    const out = new VertexBuffer();
    let n = 0;
    for (let f = 0; f < 60; f++) {
      out.reset();
      n = layer.build(m, v, out);
    }
    return { n, out };
  };

  it('draws every one of 8,000 marks, 1,300 of them on one vehicle, and the pointer finds the last as well', () => {
    // 45 matches together have up to 7,710 in sight, one unit up to 1,234 (War Thunder, counted 2026-12-21).
    const m = marks(Array.from({ length: 8000 }, (_, i) => [i / 1000, i < 1300 ? 0 : 1 + (i % 400), 'damage', false, -1]));
    const layer = new HitMarkLayer();
    expect(settled(layer, m, view(10, Infinity)).n).toBe(8000);
    expect(new Set(layer.drawn.hit.subarray(0, 8000)).size).toBe(8000);
    expect(layer.drawn.radius[7999]).toBeGreaterThan(0);
    expect(layer.left).toBe(0);
  });

  it('with a limit (a browser), the nearest vehicle keeps all of its marks and the rest are counted', () => {
    const m = marks(Array.from({ length: 3000 }, (_, i) => [i / 1000, i < 1300 ? 0 : 1 + (i % 100), 'damage', false, -1]));
    const layer = new HitMarkLayer(1500);
    const first = new VertexBuffer();
    layer.build(m, view(10, Infinity), first);
    // Still coming in: nothing is called missing yet.
    expect(layer.left).toBe(0);
    expect(settled(layer, m, view(10, Infinity)).n).toBe(1500);
    expect(Array.from(layer.drawn.hit.subarray(0, 1500)).filter((h) => h < 1400).length).toBe(1300);
    expect(layer.left).toBe(1500);
  });

  it('leaves a mark out by its size on screen, never by its age', () => {
    // The oldest is a 152 mm hole, the newest rifle rounds.
    const m = marks([[0, 0, 'damage', false, -1], ...Array.from({ length: 50 }, (_, i): [number, number, Outcome, boolean, number] => [1 + i, 0, 'hit', false, -1])]);
    m.calibre.fill(7.62);
    m.calibre[0] = 152;
    indexByUnit(m);
    const layer = new HitMarkLayer();
    const at = (ps: number) => settled(layer, m, { ...view(100, Infinity), pixelSize: () => ps }).n;
    expect(at(0.1)).toBe(1);
    expect(layer.drawn.hit[0]).toBe(100);
    // Zoomed in, every one of them.
    expect(at(0.001)).toBe(51);
  });

  it('draws a mark at its least size with a third of the triangles, as wide and in the same colours', () => {
    for (const [outcome, kill] of [['damage', false], ['kill', true], ['nodamage', false], ['hit', false]] as [Outcome, boolean][]) {
      const m = marks([[1, 0, outcome, kill, -1]]);
      const layer = new HitMarkLayer();
      const hole = markRadius(120, 0, 1) * (kill ? 1.4 : 1);
      const one = (ps: number) => {
        const r = settled(layer, m, { ...view(10, Infinity), pixelSize: () => ps });
        return { n: r.out.count, wide: layer.drawn.radius[0], colours: new Set(colours(r.out).keys()) };
      };
      // Just over and just under the size where its hole is as small as one is drawn (1.2 px).
      const whole = one(hole / 1.21), small = one(hole / 1.19);
      expect(small.n, outcome).toBeLessThan(whole.n * 0.6);
      expect(small.wide / whole.wide).toBeCloseTo(1, 1);
      expect([...small.colours].sort()).toEqual([...whole.colours].sort());
    }
  });

  it('spends nothing on units out of the picture', () => {
    const m = marks([[1, 0, 'damage', false, -1], [1, 5, 'damage', false, -1]]);
    const layer = new HitMarkLayer();
    const asked: number[] = [];
    const v = { ...view(10, Infinity), inSight: (x: number, _y: number, _z: number, r: number) => (asked.push(r), x < 40) };
    expect(settled(layer, m, v).n).toBe(1);
    expect(layer.drawn.hit[0]).toBe(100);
    expect(Math.min(...asked)).toBeGreaterThan(10);
  });

  it('puts a point onto the nearest surface of the figure, turned to it', () => {
    // A box 4 m long, 2 m high, 2 m wide.
    const k = newKit();
    const c: Vec3[] = [];
    for (const x of [-2, 2]) for (const y of [0, 2]) for (const z of [-1, 1]) c.push([x, y, z]);
    const quad = (a: number, b: number, cc: number, d: number) => {
      for (const i of [a, b, cc, a, cc, d]) k.team.vn(c[i], [0, 0, 0], [1, 1, 1]);
    };
    quad(0, 1, 3, 2);
    quad(4, 6, 7, 5);
    quad(0, 4, 5, 1);
    quad(2, 3, 7, 6);
    quad(1, 5, 7, 3);
    quad(0, 2, 6, 4);
    const t = finish(k, 'ground');
    // Above the roof, and off the right side with the shot going left.
    const out = snapToFigure(t, Float32Array.of(0.5, 2.4, 0.2, 0.3, 1, 1.5), Float32Array.of(NaN, NaN), Float32Array.of(NaN, NaN, NaN, 0, 0, -1));
    expect(out[1]).toBeCloseTo(2, 5);
    expect(out[4]).toBeCloseTo(1, 5);
    expect(out[SNAP_STRIDE + 2]).toBeCloseTo(1, 5);
    expect(out[SNAP_STRIDE + 5]).toBeCloseTo(1, 5);
    // Just inside the right side near the front, the shot coming from ahead: on the front, not the nearer side.
    const front = snapToFigure(t, Float32Array.of(1.5, 1, 0.9), Float32Array.of(NaN), Float32Array.of(-1, 0, 0));
    expect(front[0]).toBeCloseTo(2, 5);
    expect(front[2]).toBeCloseTo(0.9, 5);
    expect(front[3]).toBeCloseTo(1, 5);
    // Points on the front, the sides and the roof, sent 1.6 times too far out: the scale found brings them back.
    const pts: number[] = [];
    const dir: number[] = [];
    for (let i = 0; i < 30; i++) {
      const a = (i % 7) / 7 - 0.4, b = (i % 5) / 5;
      const [p, d] = [
        [[2, 0.2 + b * 1.6, a * 2], [-1, 0, 0]],
        [[a * 3.5, 0.2 + b * 1.6, 1], [0, 0, -1]],
        [[a * 3.5, 2, a * 1.5], [0, -1, 0]],
      ][i % 3];
      pts.push(...p.map((v) => v * 1.6));
      dir.push(...d);
    }
    const scale = fitScale([{ t, pts: Float32Array.from(pts), dir: Float32Array.from(dir) }]);
    expect(scale).toBeGreaterThan(0.6);
    expect(scale).toBeLessThan(0.65);
    // In the figure's metres already: left as they are.
    expect(fitScale([{ t, pts: Float32Array.from(pts, (v) => v / 1.6), dir: Float32Array.from(dir) }])).toBe(1);
  });
  it("puts a point inside a tank onto its outer surface, never under the turret, and onto the part it struck", () => {
    for (const name of ['t-90m', 'leopard-2a5', 'm4a3-76w-sherman', 'tiger-ii-h', 'bf-109-g6', 'iowa']) {
      if (!CATALOG[name]) continue;
      const t = CATALOG[name].build();
      const tb = turretOf(t);
      // Points all through the figure's box, the shot's way not known: each goes to a surface one can see.
      const pts: number[] = [];
      for (let i = 0; i < 6; i++) for (let j = 0; j < 4; j++) for (let q = 0; q < 3; q++) pts.push(t.min[0] + ((i + 0.5) / 6) * (t.max[0] - t.min[0]), t.min[1] + ((j + 0.5) / 4) * (t.max[1] - t.min[1]), t.min[2] + ((q + 0.5) / 3) * (t.max[2] - t.min[2]));
      const n = pts.length / 3;
      // The turret as built at the hit (its yaw known), so each point says whether it went onto the turret.
      const out = snapToFigure(t, Float32Array.from(pts), new Float32Array(n).fill(tb ? tb.rest : NaN), new Float32Array(n * 3).fill(NaN));
      for (let i = 0; i < n; i++) {
        const o = i * SNAP_STRIDE;
        expect(Number.isFinite(out[o]), name).toBe(true);
        // Nothing on the hull's roof under the turret: a point there would be covered by it.
        if (tb && out[o + 6] === 0 && Math.hypot(out[o] - tb.px, out[o + 2] - tb.pz) < tb.reach * 0.5) expect(out[o + 1], `${name} point ${i}`).toBeLessThan(tb.min[1] - 0.05);
      }
      if (!tb) continue;
      // Told it struck the turret, a point low on the hull's side goes onto the turret; told the hull, it stays there.
      const p = Float32Array.of(tb.px, tb.min[1] - 0.4, t.max[2] - 0.1);
      const yaw = Float32Array.of(tb.rest);
      expect(snapToFigure(t, p, yaw, Float32Array.of(NaN, NaN, NaN), 1, Uint8Array.of(HitPart.Turret))[6], name).toBe(1);
      expect(snapToFigure(t, p, yaw, Float32Array.of(NaN, NaN, NaN), 1, Uint8Array.of(HitPart.Hull))[6], name).toBe(0);
    }
  });

  it('draws nothing of a mark whose surface faces away from the eye: no hint in the air', () => {
    const m = marks([[1, 0, 'damage', false, -1]]);
    m.vehicles[0].reach = 8;
    const draw = (normalUp: number) => {
      m.normal[1] = normalUp;
      const out = new VertexBuffer();
      const n = new HitMarkLayer().build(m, view(1, Infinity), out);
      return { n, vertices: out.count };
    };
    expect(draw(-1)).toEqual({ n: 0, vertices: 0 });
    expect(draw(1).n).toBe(1);
  });

  it('draws a unit\'s marks only once it is drawn as the figure they lie on, never on a box, a symbol or a stand-in', () => {
    const m = marks([[1, 0, 'damage', false, -1]]);
    m.vehicles[0].figure = 'tank@model:test:t1';
    const drawn = (kind: string | undefined, real: boolean | undefined) => {
      const v = view(5, Infinity);
      const pose = v.poseOf;
      v.poseOf = (p, b, o) => {
        if (!pose(p, b, o)) return false;
        o.kind = kind;
        o.real = real;
        return true;
      };
      const out = new VertexBuffer();
      return { n: new HitMarkLayer().build(m, v, out), vertices: out.count };
    };
    // A box or a symbol; the stand-in while the model is on its way; another figure: nothing at all.
    expect(drawn('', false)).toEqual({ n: 0, vertices: 0 });
    expect(drawn('tank@model:test:t1', false)).toEqual({ n: 0, vertices: 0 });
    expect(drawn('tank', true)).toEqual({ n: 0, vertices: 0 });
    // The model itself, from the frame it is drawn.
    expect(drawn('tank@model:test:t1', true).n).toBe(1);
    // Not put on any figure (no figure to snap to): not drawn, where the data says it would hang in the air.
    m.vehicles[0].lost = true;
    expect(drawn('tank@model:test:t1', true)).toEqual({ n: 0, vertices: 0 });
  });

  it('keeps every mark on the surface of the figure it was put on, within a few centimetres, seen from any side', () => {
    const name = ['t-90m', 'leopard-2a5', 'm4a3-76w-sherman'].find((x) => CATALOG[x]);
    if (!name) return;
    const t = CATALOG[name].build();
    // Points all through and around the figure's box, the shot's way not known.
    const list: [number, number, Outcome, boolean, number][] = [];
    const pts: number[] = [];
    for (let i = 0; i < 5; i++)
      for (let j = 0; j < 3; j++)
        for (let q = 0; q < 3; q++) {
          list.push([1, 0, (['damage', 'nodamage', 'hit', 'kill'] as const)[(i + j + q) % 4], false, -1]);
          pts.push(t.min[0] - 0.3 + ((i + 0.5) / 5) * (t.max[0] - t.min[0] + 0.6), t.min[1] + ((j + 0.5) / 3) * (t.max[1] - t.min[1] + 0.3), t.min[2] - 0.3 + ((q + 0.5) / 3) * (t.max[2] - t.min[2] + 0.6));
        }
    const m = marks(list);
    m.local.set(pts);
    m.normal.fill(NaN);
    m.vehicles = [{ figure: name, marks: list.map((_, k) => k), done: false, asked: false }];
    expect(placeOnFigure(m, 0)).toBe(true);
    // Each mark's point on one of the figure's triangles (a millimetre).
    const tris: number[][] = [];
    for (const v of [t.team, t.fixed]) for (let k = 0; k + 21 <= v.length; k += 21) tris.push([v[k], v[k + 1], v[k + 2], v[k + 7], v[k + 8], v[k + 9], v[k + 14], v[k + 15], v[k + 16]]);
    for (let k = 0; k < m.count; k++) {
      const p: Vec3 = [m.local[k * 3], m.local[k * 3 + 1], m.local[k * 3 + 2]];
      let best = Infinity;
      for (const tr of tris) best = Math.min(best, pointTriangle(p, tr));
      expect(best, `mark ${k}`).toBeLessThan(0.001);
    }
    // Drawn from eight sides: every vertex in its mark's surface plane, off it by no more than the depth offset.
    for (let side = 0; side < 8; side++) {
      const a = (side / 8) * Math.PI * 2;
      const v = view(5, Infinity);
      v.eye = [Math.cos(a) * 15, 6, Math.sin(a) * 15];
      v.pixelSize = () => 0.002;
      v.poseOf = (_p, _b, o) => {
        Object.assign(o, { x: 0, y: 0, z: 0, scale: 1, row: -1, kind: name, real: true });
        o.f[0] = 1; o.f[1] = 0; o.f[2] = 0;
        o.u[0] = 0; o.u[1] = 1; o.u[2] = 0;
        return true;
      };
      const out = new VertexBuffer();
      const layer = new HitMarkLayer();
      const n = layer.build(m, v, out);
      expect(n, `side ${side}`).toBeGreaterThan(0);
      // Each mark's vertices follow one another; find the mark of each by the nearest drawn centre.
      for (let i = 0; i < out.count; i++) {
        const x = out.data[i * 7], y = out.data[i * 7 + 1], z = out.data[i * 7 + 2];
        let off = Infinity;
        for (let k = 0; k < m.count; k++) {
          const dx = x - m.local[k * 3], dy = y - m.local[k * 3 + 1], dz = z - m.local[k * 3 + 2];
          if (Math.hypot(dx, dy, dz) > 0.6) continue;
          off = Math.min(off, Math.abs(dx * m.normal[k * 3] + dy * m.normal[k * 3 + 1] + dz * m.normal[k * 3 + 2]));
        }
        expect(off, `side ${side} vertex ${i}`).toBeLessThan(0.03);
      }
    }
  });

  it('raises a mark on a gun with the gun, about its trunnion', () => {
    const p = [3, 1, 0];
    raiseWithGun(p, { pivot: [1, 1, 0], rest: 0, pitch: 0 }, 0.3, true);
    expect(p[0]).toBeCloseTo(1 + 2 * Math.cos(0.3), 6);
    expect(p[1]).toBeCloseTo(1 + 2 * Math.sin(0.3), 6);
    expect(p[2]).toBeCloseTo(0, 6);
    // A gun built raised already: only the difference.
    const q = [3, 1, 0];
    raiseWithGun(q, { pivot: [1, 1, 0], rest: 0, pitch: 0.3 }, 0.3, true);
    expect(q).toEqual([3, 1, 0]);
  });

  it('puts the marks back where the data had them before putting them onto another figure', () => {
    const m = marks([[1, 0, 'damage', false, -1]]);
    m.raw = Float32Array.of(0.1, 0.2, 0.3, 0, 0, -1);
    m.local.set([9, 9, 9]);
    m.joint = new Uint8Array(1).fill(2);
    m.approx = new Uint8Array(1).fill(1);
    m.vehicles[0].marks = [0];
    retarget(m, 0, 'other');
    expect(Array.from(m.local)).toEqual([0.1, 0.2, 0.3].map((x) => Math.fround(x)));
    expect(Array.from(m.dir)).toEqual([0, 0, -1]);
    expect(m.vehicles[0]).toMatchObject({ figure: 'other', done: false, asked: false, gen: 1 });
    expect(m.joint[0]).toBe(0);
    expect(m.approx[0]).toBe(0);
  });
});

/** The distance from a point to a triangle (nine floats). */
function pointTriangle(p: Vec3, t: number[]): number {
  const a: Vec3 = [t[0], t[1], t[2]], b: Vec3 = [t[3], t[4], t[5]], c: Vec3 = [t[6], t[7], t[8]];
  const sub = (u: Vec3, v: Vec3): Vec3 => [u[0] - v[0], u[1] - v[1], u[2] - v[2]];
  const dot = (u: Vec3, v: Vec3) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a);
  const d1 = dot(ab, ap), d2 = dot(ac, ap);
  const at = (s: number, u: number): number => Math.hypot(p[0] - (a[0] + ab[0] * s + ac[0] * u), p[1] - (a[1] + ab[1] * s + ac[1] * u), p[2] - (a[2] + ab[2] * s + ac[2] * u));
  if (d1 <= 0 && d2 <= 0) return at(0, 0);
  const bp = sub(p, b), d3 = dot(ab, bp), d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return at(1, 0);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return at(d1 / (d1 - d3), 0);
  const cp = sub(p, c), d5 = dot(ab, cp), d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return at(0, 1);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return at(0, d2 / (d2 - d6));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return at(1 - w, w);
  }
  const den = 1 / (va + vb + vc);
  return at(vb * den, vc * den);
}
