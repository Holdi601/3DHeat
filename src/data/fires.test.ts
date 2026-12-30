import { describe, expect, it } from 'vitest';
import type { AttributeColumn, Dataset } from '../state/types';
import { burningAt, burningCount, burningOn, FireBody, firesOf, zoneOf } from './fires';
import { DEFAULT_PLACE, FireLayer, MAX_FIRES, MAX_NEAR, zoneAlong, type FirePose } from '../figures/fires';
import { burningText } from '../ui/replay/burning';
import { VertexBuffer } from '../race/geometry';

interface Row {
  p: number;
  t: number;
  event?: string;
  id?: string;
  kind?: string;
  local?: [number, number, number];
}

function cat(name: string, rows: Row[], get: (r: Row) => string): AttributeColumn {
  const labels = [...new Set(rows.map(get))];
  return { name, kind: 'category', data: Uint32Array.from(rows, (r) => labels.indexOf(get(r))), min: 0, max: labels.length - 1, categories: labels };
}

function dataset(rows: Row[], persons: number): Dataset {
  rows = [...rows].sort((a, b) => a.t - b.t);
  const n = rows.length;
  const attrs: AttributeColumn[] = [
    cat('event', rows, (r) => r.event ?? 'position'),
    cat('fireId', rows, (r) => r.id ?? ''),
    cat('kind', rows, (r) => r.kind ?? 'tank'),
  ];
  ['fireLocalX', 'fireLocalY', 'fireLocalZ'].forEach((name, c) =>
    attrs.push({ name, kind: 'number', data: Float32Array.from(rows, (r) => (r.local ? r.local[c] : NaN)), min: -5, max: 5 }),
  );
  return {
    id: 'fires',
    name: 'fires',
    count: n,
    px: new Float32Array(n),
    py: new Float32Array(n),
    pz: new Float32Array(n),
    time: Float32Array.from(rows, (r) => r.t),
    personId: Uint32Array.from(rows, (r) => r.p),
    personLabels: Array.from({ length: persons }, (_, i) => `P${i}`),
    timeSorted: true,
    attrs,
  } as unknown as Dataset;
}

function track(p: number, t1: number): Row[] {
  return Array.from({ length: t1 + 1 }, (_, t) => ({ p, t }));
}

describe('fires', () => {
  it('pairs each fire_on with its fire_off by id, with its place and body', () => {
    const rows: Row[] = [
      ...track(0, 60),
      ...track(1, 60),
      { p: 0, t: 10, event: 'fire_on', id: '301:969', local: [0.5, 1.4, 1.7] },
      { p: 0, t: 12, event: 'fire_on', id: '200:858' },
      { p: 0, t: 15, event: 'fire_off', id: '200:858' },
      { p: 0, t: 20, event: 'fire_off', id: '301:969' },
      // Never put out: burns to its last row. A gun burst is not a fire.
      { p: 1, t: 30, event: 'fire_on', id: '1:2', kind: 'ship' },
      { p: 1, t: 31, event: 'fire_start' },
    ];
    const f = firesOf(dataset(rows, 2));
    expect(f.count).toBe(3);
    expect(Array.from(f.from)).toEqual([10, 12, 30]);
    expect(Array.from(f.to)).toEqual([20, 15, 60]);
    expect(Array.from(f.local.subarray(0, 3)).map((v) => Math.round(v * 10) / 10)).toEqual([0.5, 1.4, 1.7]);
    expect(Number.isNaN(f.local[3])).toBe(true);
    expect(f.body[2]).toBe(FireBody.Ship);
    expect(f.longest).toBe(30);
    const at = (t: number) => {
      const k: number[] = [];
      burningAt(f, t, 100, (i) => void k.push(i));
      return k.sort();
    };
    expect(at(9)).toEqual([]);
    expect(at(13)).toEqual([0, 1]);
    expect(at(16)).toEqual([0]);
    expect(at(25)).toEqual([]);
    expect(at(45)).toEqual([2]);
  });

  it('pairs oldest first where the data has no fire id', () => {
    const rows: Row[] = [...track(0, 30), { p: 0, t: 5, event: 'burning' }, { p: 0, t: 6, event: 'on_fire' }, { p: 0, t: 9, event: 'extinguished' }];
    const f = firesOf(dataset(rows, 1));
    expect(Array.from(f.to)).toEqual([9, 30]);
  });

  it('has none without fire rows', () => {
    expect(firesOf(dataset([...track(0, 5), { p: 0, t: 2, event: 'fire_start' }], 1)).count).toBe(0);
  });

  it('reads no fire from a gun firing: a bare `fire` row is a shot (Squad, the synthetic matches)', () => {
    expect(firesOf(dataset([...track(0, 30), { p: 0, t: 2, event: 'fire' }, { p: 0, t: 3, event: 'fire' }], 1)).count).toBe(0);
  });
});

describe('fire layer', () => {
  const pose = (x: number) => (_p: number, _b: number, out: FirePose) => {
    out.x = x;
    out.y = 0;
    out.z = 0;
    // Facing +z, upright: right is f x u = -x.
    out.f[0] = 0;
    out.f[1] = 0;
    out.f[2] = 1;
    out.u[0] = 0;
    out.u[1] = 1;
    out.u[2] = 0;
    return true;
  };

  it('draws a flame and smoke at the point on the unit up close, a glow far off', () => {
    const rows: Row[] = [...track(0, 30), { p: 0, t: 5, event: 'fire_on', id: 'a', local: [2, 1, 1] }];
    const f = firesOf(dataset(rows, 1));
    const layer = new FireLayer();
    const out = new VertexBuffer();
    const view = { t: 10, eye: [0, 5, -50], pixelSize: () => 0.01, units: 1, poseOf: pose(100) };
    expect(layer.build(f, view, out)).toBe(1);
    expect(layer.near).toBe(1);
    // The flame's foot is at the point: 2 forward (+z), 1 up, 1 right (-x).
    const d = out.data;
    const foot = [(d[0] + d[7]) / 2, d[1], (d[2] + d[9]) / 2];
    expect(foot[0]).toBeCloseTo(99, 3);
    expect(foot[1]).toBeCloseTo(1, 3);
    expect(foot[2]).toBeCloseTo(2, 3);
    const nearVerts = out.count;
    out.reset();
    // A pixel covers 10 m: a glow, a few pixels big.
    layer.build(f, { ...view, pixelSize: () => 10 }, out);
    expect(layer.far).toBe(1);
    // Round and soft, never a square: a middle and an edge that is gone, and fainter the smaller the fire is on screen.
    const glow = (px: number) => {
      out.reset();
      layer.build(f, { ...view, pixelSize: () => px }, out);
      const v = Array.from({ length: out.count }, (_, i) => Array.from(out.data.subarray(i * 7, i * 7 + 7)));
      const [cx, cy, cz] = v[0];
      const rim = v.filter((p) => Math.hypot(p[0] - cx, p[1] - cy, p[2] - cz) > 1e-6);
      return { alpha: v[0][6], rim: rim.map((p) => p[6]), radii: rim.map((p) => Math.hypot(p[0] - cx, p[1] - cy, p[2] - cz) / px) };
    };
    const [closer, farther] = [glow(0.5), glow(10)];
    for (const g of [closer, farther]) {
      expect(g.rim.length).toBeGreaterThan(8);
      expect(g.rim.every((a) => a === 0)).toBe(true);
      expect(Math.max(...g.radii) - Math.min(...g.radii)).toBeLessThan(0.01);
    }
    expect(farther.alpha).toBeLessThan(closer.alpha * 0.6);
    expect(farther.radii[0]).toBeLessThan(6);
    expect(nearVerts).toBeGreaterThan(6);
    out.reset();
    expect(layer.build(f, { ...view, t: 40 }, out)).toBe(0);
  });

  it('puts a fire with no place on a tank engine deck, and keeps to its budget', () => {
    const rows: Row[] = [...track(0, 30)];
    for (let i = 0; i < MAX_NEAR + 10; i++) rows.push({ p: 0, t: 5, event: 'fire_on', id: `f${i}` });
    const f = firesOf(dataset(rows, 1));
    const layer = new FireLayer();
    const out = new VertexBuffer();
    layer.build(f, { t: 10, eye: [0, 5, -50], pixelSize: () => 0.01, units: 1, poseOf: pose(0) }, out);
    expect(layer.near).toBe(MAX_NEAR);
    expect(layer.far).toBe(10);
    const [a, b] = DEFAULT_PLACE[FireBody.Ground];
    const foot = [(out.data[0] + out.data[7]) / 2, out.data[1], (out.data[2] + out.data[9]) / 2];
    expect(foot[1]).toBeCloseTo(b, 3);
    expect(foot[2]).toBeCloseTo(a, 3);
  });

  it('burns on a person, not where a vehicle has its engine: far off and enlarged the glow stays on the body', () => {
    const f = firesOf(dataset([...track(0, 30), { p: 0, t: 5, event: 'fire_on', id: 'a' }], 1));
    const layer = new FireLayer();
    const out = new VertexBuffer();
    // `length` and how many times its true size the figure is drawn.
    const foot = (length: number, scale: number, px = 0.001) => {
      out.reset();
      const at = pose(0);
      const poseOf = (p: number, b: number, o: FirePose) => ((o.length = length), at(p, b, o), (o.scale = scale), true);
      layer.build(f, { t: 10, eye: px < 1 ? [0, 5, -50] : [0, 5000, -5000], pixelSize: () => px, units: 1, poseOf }, out);
      return px < 1 ? [(out.data[0] + out.data[7]) / 2, out.data[1], (out.data[2] + out.data[9]) / 2] : Array.from(out.data.subarray(0, 3));
    };
    const [x, y, z] = foot(1.8, 1);
    expect([x, z].every((v) => Math.abs(v) < 1e-3)).toBe(true);
    expect(y).toBeCloseTo(0.9, 3);
    // Drawn 40 times its size (72 m), a pixel 10 m, from above: the glow is over the body, not 88 m behind it.
    const g = foot(1.8, 40, 10);
    expect(Math.hypot(g[0], g[2])).toBeLessThan(36);
    expect(g[1]).toBeGreaterThan(36);
    expect(g[1]).toBeLessThan(73);
    // A tank, and a figure whose length is not known, as before.
    for (const l of [7, NaN]) expect(foot(l, 1)[2]).toBeCloseTo(DEFAULT_PLACE[FireBody.Ground][0], 3);
  });

  it('draws every fire in the app and says what a browser leaves out; the largest on screen in detail', () => {
    const n = MAX_FIRES + 1000;
    const rows: Row[] = [...track(0, 30)];
    for (let i = 0; i < n; i++) rows.push({ p: 0, t: 5, event: 'fire_on', id: `f${i}` });
    const f = firesOf(dataset(rows, 1));
    // Each fire at a place of its own: the later ones farther off, so smaller.
    for (let k = 0; k < f.count; k++) f.local.set([k, 0, 0], k * 3);
    const view = { t: 10, eye: [0, 0, 0] as const, pixelSize: (x: number, y: number, z: number) => Math.hypot(x, y, z) / 10_000 + 1e-4, units: 1, poseOf: pose(0) };
    const app = new FireLayer(Infinity);
    const out = new VertexBuffer();
    expect(app.build(f, view, out)).toBe(n);
    expect(app.left).toBe(0);
    // From the next frame on the largest are the ones in detail, whatever order the fires come in.
    out.reset();
    app.build(f, view, out);
    expect(app.near).toBe(MAX_NEAR);
    expect(app.near + app.far).toBe(n);
    const web = new FireLayer();
    out.reset();
    expect(web.build(f, view, out)).toBe(MAX_FIRES);
    expect(web.left).toBe(1000);
  });

  it('keeps flooding apart from fire: its own spans, paired by floodId, drawn as water at the waterline', () => {
    const rows: Row[] = [...track(0, 60), { p: 0, t: 5, event: 'fire_on', id: 'a', kind: 'cruiser' }, { p: 0, t: 8, event: 'flood_on', kind: 'cruiser' }, { p: 0, t: 9, event: 'fire_off', id: 'a' }, { p: 0, t: 20, event: 'flood_off', kind: 'cruiser' }];
    const d = dataset(rows, 1);
    d.attrs.push(cat('floodId', [...rows].sort((a, b) => a.t - b.t), () => 'w1'));
    const f = firesOf(d);
    expect(f.count).toBe(2);
    expect(Array.from(f.flood)).toEqual([0, 1]);
    expect(Array.from(f.to)).toEqual([9, 20]);
    expect(f.body[1]).toBe(FireBody.Ship);
    // Drawn: at 10 s only the flooding, in blue and white, nothing of a flame's orange or smoke.
    const out = new VertexBuffer();
    const pose = (_p: number, _b: FireBody, o: FirePose) => {
      Object.assign(o, { x: 0, y: 0, z: 0, f: [1, 0, 0], u: [0, 1, 0], scale: 1 });
      return true;
    };
    const n = new FireLayer().build(f, { t: 10, eye: [0, 20, -60], pixelSize: () => 0.01, units: 1, poseOf: pose }, out);
    expect(n).toBe(1);
    let maxY = -Infinity;
    for (let i = 0; i < out.count; i++) {
      const [r, , b] = [out.data[i * 7 + 3], out.data[i * 7 + 4], out.data[i * 7 + 5]];
      expect(b).toBeGreaterThanOrEqual(r);
      maxY = Math.max(maxY, out.data[i * 7 + 1]);
    }
    // Low spray, not a column of smoke.
    expect(maxY).toBeLessThan(8);
  });

  it('burns several zones of one ship at once, each on its own stretch of the hull, and counts them apart', () => {
    // A World of Warships cruiser: fires in zones 1 and 4 at once, flooding in zone 2 (heat3d-wows 0.11 rows, no impact point).
    const rows: Row[] = [
      ...track(0, 60),
      ...track(1, 60),
      { p: 0, t: 5, event: 'fire_on', id: 'f1', kind: 'cruiser' },
      { p: 0, t: 6, event: 'fire_on', id: 'f4', kind: 'cruiser' },
      { p: 0, t: 7, event: 'flood_on', kind: 'cruiser' },
      { p: 0, t: 30, event: 'fire_off', id: 'f1' },
      { p: 0, t: 40, event: 'fire_off', id: 'f4' },
      { p: 0, t: 45, event: 'flood_off', kind: 'cruiser' },
      { p: 1, t: 8, event: 'fire_on', id: 'g', kind: 'cruiser' },
      { p: 1, t: 12, event: 'fire_off', id: 'g' },
    ];
    const d = dataset(rows, 2);
    const sorted = [...rows].sort((a, b) => a.t - b.t);
    const part = (r: Row) => (r.event === 'fire_on' ? (r.id === 'f1' ? 'fire zone 1' : r.id === 'f4' ? 'fire zone 4' : 'fire zone 2') : '');
    d.attrs.push(cat('firePart', sorted, part), cat('floodPart', sorted, (r) => (r.event === 'flood_on' ? 'flood zone 2' : '')), cat('floodId', sorted, () => 'w'));
    const f = firesOf(d);
    expect(f.count).toBe(4);
    expect(zoneOf('fire zone 4')).toBe(4);
    expect(zoneOf('engine')).toBe(0);
    expect(f.zones).toEqual([4, 2]);
    // At 10 s: ship 0 has two fires and a flood, ship 1 one fire; the legend counts every unit.
    const b = burningOn(f, 0, 10);
    expect(b.fires).toEqual(['fire zone 1', 'fire zone 4']);
    expect(b.floods).toEqual(['flood zone 2']);
    expect(burningText(b)).toBe('2 fires (zone 1, zone 4) · 1 flood (zone 2)');
    expect(burningCount(f, 10)).toEqual({ fires: 3, floods: 1 });
    expect(burningCount(f, 35)).toEqual({ fires: 1, floods: 1 });
    expect(burningText(burningOn(f, 0, 50))).toBe('');
    // Drawn on a 180 m hull: zone 1 well forward, zone 4 well aft, the flood amidships-forward at the waterline.
    expect(zoneAlong(1, 4, 180)).toBeCloseTo(72, 6);
    expect(zoneAlong(4, 4, 180)).toBeCloseTo(-72, 6);
    const out = new VertexBuffer();
    const at: number[] = [];
    const pose = (p: number, _b: FireBody, o: FirePose) => {
      if (p !== 0) return false;
      Object.assign(o, { x: 0, y: 0, z: 0, f: [1, 0, 0], u: [0, 1, 0], scale: 1, length: 180 });
      return true;
    };
    const layer = new FireLayer();
    expect(layer.build(f, { t: 10, eye: [0, 30, -80], pixelSize: () => 0.01, units: 1, poseOf: pose }, out)).toBe(3);
    // The flames' x spread: from about +72 m to about -72 m along the hull.
    for (let i = 0; i < out.count; i++) at.push(out.data[i * 7]);
    expect(Math.max(...at)).toBeGreaterThan(60);
    expect(Math.min(...at)).toBeLessThan(-60);
  });
});
