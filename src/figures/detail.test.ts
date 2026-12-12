import { describe, expect, it } from 'vitest';
import { buildAt, detailLevel, type DetailLevel, FAR_OVER_TINY, tinyBelowPx, tinyFromPx, detailLevelHeld, FAR_RATIO, farBelowPx, FINE_FROM_PX, FINE_PX_MAX, FIGURE_VERTEX_BUDGET, fineHeld, FULL_FROM_PX, FULL_PX_MAX, governFine, governFull, type Governed, HOLD, lodFromPx, MODEL_DETAILS, clampDistance, DETAIL_DISTANCE_DEFAULT, DETAIL_DISTANCE_MAX, DETAIL_DISTANCE_MAX_APP, DETAIL_DISTANCE_MIN, distanceMax, distanceLowered, effectiveDistance, fineFloorPx, fineFromFor, fullFloorPx, governGpuFull, GPU_LATE_HOLD_MS } from './detail';
import { decodePackFigure, encodePackFigure, lodCounts, lodWords, WIDE_COUNTS } from './figurepackBin';
import type { Template } from './kit';
import { buildMeshFigure, decodeLod, finestDeferred, lodTriangles, type MeshFigureData } from './meshfig';
import { figureFromModelGlb } from './modelpack';
import { TINY_TRIANGLES, tinyBuild, tinyReady } from './tiny';

/** A flat grid of `n` x `n` corners, 2 (n - 1)^2 triangles, `size` metres across. */
function grid(n: number, size: number): { p: Float32Array; i: Uint16Array } {
  const p = new Float32Array(n * n * 3);
  for (let z = 0; z < n; z++)
    for (let x = 0; x < n; x++) {
      const o = (z * n + x) * 3;
      p[o] = (x / (n - 1) - 0.5) * size;
      p[o + 1] = 1 + 0.2 * Math.sin(x * 0.3) * Math.cos(z * 0.2);
      p[o + 2] = (z / (n - 1) - 0.5) * size;
    }
  const i = new Uint16Array((n - 1) * (n - 1) * 6);
  let k = 0;
  for (let z = 0; z + 1 < n; z++)
    for (let x = 0; x + 1 < n; x++) {
      const a = z * n + x;
      i.set([a, a + n, a + 1, a + 1, a + n, a + n + 1], k);
      k += 6;
    }
  return { p, i };
}

/** A unit file in the pack layout with one `hull` part per level of detail, each the given grid. */
function glbOf(levels: { p: Float32Array; i: Uint16Array }[]): Uint8Array {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const views: object[] = [];
  const accessors: object[] = [];
  const meshes: object[] = [];
  const nodes: { name: string; mesh?: number; children?: number[]; extras?: object }[] = [{ name: 'unit', children: [], extras: { anchor: 'ground' } }];
  const add = (b: Uint8Array) => {
    views.push({ buffer: 0, byteOffset: size, byteLength: b.length });
    chunks.push(b);
    size += (b.length + 3) & ~3;
    if (b.length & 3) chunks.push(new Uint8Array(4 - (b.length & 3)));
    return views.length - 1;
  };
  levels.forEach((g, l) => {
    accessors.push({ bufferView: add(new Uint8Array(g.p.buffer)), componentType: 5126, count: g.p.length / 3, type: 'VEC3' });
    accessors.push({ bufferView: add(new Uint8Array(g.i.buffer)), componentType: 5123, count: g.i.length, type: 'SCALAR' });
    meshes.push({ primitives: [{ attributes: { POSITION: accessors.length - 2 }, indices: accessors.length - 1 }] });
    const hull = nodes.push({ name: 'hull', mesh: meshes.length - 1 }) - 1;
    nodes[0].children!.push(nodes.push({ name: `lod${l}`, children: [hull] }) - 1);
  });
  let js = new TextEncoder().encode(JSON.stringify({ asset: { version: '2.0' }, nodes, meshes, accessors, bufferViews: views, buffers: [{ byteLength: size }] }));
  if (js.length & 3) js = new Uint8Array([...js, ...new Array(4 - (js.length & 3)).fill(32)]);
  const bin = new Uint8Array(size);
  let o = 0;
  for (const c of chunks) {
    bin.set(c, o);
    o += c.length;
  }
  const out = new Uint8Array(28 + js.length + bin.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, out.length, true);
  dv.setUint32(12, js.length, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(js, 20);
  dv.setUint32(20 + js.length, bin.length, true);
  dv.setUint32(24 + js.length, 0x004e4942, true);
  out.set(bin, 28 + js.length);
  return out;
}

const tpl = (n: number): Template => ({ team: new Float32Array(0), fixed: new Float32Array(0), min: [0, 0, 0], max: [1, 1, 1], anchor: 'ground', triangles: n });

describe('figure detail by size on screen', () => {
  it('draws the full build from 40 px, the far build only when truly tiny', () => {
    expect(FULL_FROM_PX).toBe(40);
    expect(detailLevel(600)).toBe(0);
    expect(detailLevel(120)).toBe(0);
    // A tank at a usual viewing distance (60 m away, about 70 px long) is full detail; it was the coarse build below 120 px.
    expect(detailLevel(70)).toBe(0);
    expect(detailLevel(40)).toBe(0);
    expect(detailLevel(39)).toBe(1);
    expect(detailLevel(40 / FAR_RATIO)).toBe(1);
    expect(detailLevel(12)).toBe(2);
    expect(detailLevel(2)).toBe(2);
    // Raised while frames run late (the GPU tracks' governor): the same rule from higher up.
    expect(detailLevel(70, 100)).toBe(1);
    expect(detailLevel(30, 100)).toBe(2);
    // No size known: full.
    expect(detailLevel(0)).toBe(0);
  });

  it('hands a heavy second build over to the far one by its triangles, not at a fixed 13 px', () => {
    // A light coarse build keeps the usual third of the full threshold.
    expect(lodFromPx(15_000)).toBeLessThanOrEqual(40 / FAR_RATIO);
    expect(farBelowPx(FULL_FROM_PX, lodFromPx(15_000))).toBe(40 / FAR_RATIO);
    // A helicopter whose second build is 990,000 triangles: the far build (8,000) until about 100 px, not 13.
    const heavy = lodFromPx(990_000);
    expect(heavy).toBe(100);
    expect(detailLevel(13, FULL_FROM_PX, heavy)).toBe(2);
    expect(detailLevel(60, FULL_FROM_PX, heavy)).toBe(2);
    expect(detailLevel(99, FULL_FROM_PX, heavy)).toBe(2);
    expect(detailLevel(100, FULL_FROM_PX, heavy)).toBe(0);
    // Raised with the governor's threshold, and held on the way down like the rest.
    expect(detailLevel(150, 80, heavy)).toBe(2);
    expect(detailLevelHeld(95, 0, FULL_FROM_PX, heavy)).toBe(0);
    expect(detailLevelHeld(80, 0, FULL_FROM_PX, heavy)).toBe(2);
    // Never past what a byte of the GPU tracks' slot holds.
    expect(lodFromPx(1e12)).toBe(255);
    expect(lodFromPx(0)).toBe(0);
  });

  it('holds a unit at its level until it is clearly past the line, so a unit near it does not pop back and forth', () => {
    expect(HOLD).toBeGreaterThan(0.7);
    expect(HOLD).toBeLessThan(1);
    // Coming closer: finer at once.
    expect(detailLevelHeld(41, 1)).toBe(0);
    expect(detailLevelHeld(14, 2)).toBe(1);
    // Moving away: kept at full detail down to 40 * HOLD = 34 px, coarse below that.
    expect(detailLevelHeld(39, 0)).toBe(0);
    expect(detailLevelHeld(35, 0)).toBe(0);
    expect(detailLevelHeld(33, 0)).toBe(1);
    // Far straight from full when it shrank that much at once.
    expect(detailLevelHeld(5, 0)).toBe(2);
    // A unit seen for the first time: the plain rule.
    expect(detailLevelHeld(39, undefined)).toBe(1);
    // Hovering around 40 px with a few percent of wobble: one change, not one per frame.
    let lv: DetailLevel | undefined;
    let changes = 0;
    for (let f = 0; f < 600; f++) {
      const px = 40 + 2.5 * Math.sin(f * 0.7);
      const now = detailLevelHeld(px, lv);
      if (lv !== undefined && now !== lv) changes++;
      lv = now;
    }
    expect(changes).toBe(0);
    // The finest build the same way.
    expect(fineHeld(85, false)).toBe(true);
    expect(fineHeld(75, false)).toBe(false);
    expect(fineHeld(75, true)).toBe(true);
    expect(fineHeld(60, true)).toBe(false);
    expect(fineHeld(70, false, Infinity)).toBe(false);
    expect(MODEL_DETAILS).toEqual(['auto', 'high', 'highest']);
  });

  it("picks a full-detail model's finest build when it is here, its own build until then", () => {
    const fine = tpl(200_000);
    const far = tpl(2_000);
    const t = tpl(60_000);
    let here = false;
    t.coarse = () => t;
    t.far = () => far;
    t.fine = () => (here ? fine : null);
    expect(buildAt(t, 0)).toBe(t);
    here = true;
    expect(buildAt(t, 0)).toBe(fine);
    // Its finest only where those triangles show: a tank followed at the default 60 m (about 90 px) has it, one
    // 50 px long keeps its own full build (tens of thousands of triangles).
    expect(FINE_FROM_PX).toBe(80);
    expect(buildAt(t, 0, 90)).toBe(fine);
    expect(buildAt(t, 0, 50)).toBe(t);
    expect(buildAt(t, 1)).toBe(t);
    expect(buildAt(t, 2)).toBe(far);
    // A built figure: itself, its coarse build, its far build.
    const b = tpl(3000);
    const bc = tpl(1500);
    b.coarse = () => bc;
    expect(buildAt(b, 0)).toBe(b);
    expect(buildAt(b, 1)).toBe(bc);
    expect(buildAt(b, 2)).toBe(bc);
  });

  it('keeps every triangle of a model part over 65,535 triangles (the count once wrapped and the build read as garbage)', () => {
    const full = grid(190, 8); // 71,442 triangles, 36,100 corners
    const mid = grid(60, 8);
    const far = grid(12, 8);
    const fig = figureFromModelGlb(glbOf([full, mid, far]));
    const back = decodePackFigure(encodePackFigure(fig))!;
    const m = { ...fig, lods: back.lods } as MeshFigureData;
    expect(lodWords(m.lods[0])[0] & WIDE_COUNTS).toBe(WIDE_COUNTS);
    expect(lodCounts(lodWords(m.lods[0]))!.nt).toEqual([71_442]);
    // Smaller builds keep the one-word counts they always had.
    expect(lodWords(m.lods[1])[0] & WIDE_COUNTS).toBe(0);
    const [hull] = decodeLod(m, 0);
    expect(hull.idx.length / 3).toBe(71_442);
    expect(hull.p.length / 3).toBe(36_100);
    expect(hull.idx.reduce((a, b) => Math.max(a, b), 0)).toBe(36_099);
    expect(lodTriangles(m, 0)).toBe(71_442);
  });

  it("makes a full-detail model's finest build only when asked for: the figure is its second build until then", () => {
    const fig = figureFromModelGlb(glbOf([grid(190, 8), grid(60, 8), grid(12, 8)]));
    const m = fig as MeshFigureData;
    expect(finestDeferred(m)).toBe(true);
    const t = buildMeshFigure(m);
    expect(t.triangles).toBe(2 * 59 * 59);
    expect(t.coarse!()).toBe(t);
    expect(t.far!().triangles).toBe(2 * 11 * 11);
    const fine = t.fine!()!;
    expect(fine.triangles).toBe(71_442);
    expect(fine.min).toEqual(t.min);
    expect(t.fine!()).toBe(fine);
    // A small model is built whole at once, as before.
    const small = figureFromModelGlb(glbOf([grid(60, 8), grid(30, 8), grid(12, 8)])) as MeshFigureData;
    expect(finestDeferred(small)).toBe(false);
    const s = buildMeshFigure(small);
    expect(s.triangles).toBe(2 * 59 * 59);
    expect(s.fine).toBeUndefined();
    expect(s.coarse!().triangles).toBe(2 * 29 * 29);
  });

  it('draws a game model tiny where its far build is too many triangles for its size, the far one between', async () => {
    // A far build of 3,200 triangles: tiny below 40 px at the default, far up to 40, never tiny straight to coarse.
    expect(tinyFromPx(3_200)).toBe(40);
    expect(tinyBelowPx(FULL_FROM_PX, 40)).toBe(40);
    expect(tinyBelowPx(FULL_FROM_PX, 0)).toBe(0);
    expect(detailLevel(36, FULL_FROM_PX, 0, 40)).toBe(3);
    expect(detailLevel(39.9, FULL_FROM_PX, 0, 40)).toBe(3);
    expect(detailLevel(40, FULL_FROM_PX, 0, 40)).toBe(0);
    // A lighter far build: tiny below 20 px, far up to 20 * FAR_OVER_TINY, coarse after.
    expect(detailLevel(19, FULL_FROM_PX, 0, 20)).toBe(3);
    expect(detailLevel(20, FULL_FROM_PX, 0, 20)).toBe(2);
    expect(detailLevel(20 * FAR_OVER_TINY - 0.1, FULL_FROM_PX, 0, 20)).toBe(2);
    expect(detailLevel(20 * FAR_OVER_TINY, FULL_FROM_PX, 0, 20)).toBe(1);
    // Raised with the governor's threshold, never past it.
    expect(detailLevel(59, 80, 0, 20)).toBe(2);
    expect(detailLevel(60, 80, 0, 20)).toBe(1);
    expect(detailLevel(39, 80, 0, 20)).toBe(3);
    expect(tinyBelowPx(80, 255)).toBe(80);
    // Held: one at the edge does not flick between tiny and far.
    let lv: DetailLevel | undefined;
    let changes = 0;
    for (let f = 0; f < 600; f++) {
      const now = detailLevelHeld(20 + 1.2 * Math.sin(f * 0.7), lv, FULL_FROM_PX, 0, 20);
      if (lv !== undefined && now !== lv) changes++;
      lv = now;
    }
    expect(changes).toBeLessThanOrEqual(1);
    // buildAt: the tiny build where there is one, else the far one.
    const far = tpl(3_000);
    const tiny = tpl(500);
    const t = { ...tpl(60_000), far: () => far };
    expect(buildAt(t, 3)).toBe(far);
    expect(buildAt({ ...t, tiny: () => tiny }, 3)).toBe(tiny);
    // A pack model's far build cut to a tiny one.
    await tinyReady;
    const m = figureFromModelGlb(glbOf([grid(60, 8), grid(50, 8), grid(41, 8)])) as MeshFigureData;
    const f = buildMeshFigure(m).far!();
    expect(f.triangles).toBe(2 * 40 * 40);
    const small = tinyBuild(f)!;
    expect(small.triangles).toBeLessThanOrEqual(TINY_TRIANGLES * 1.5);
    expect(small.min).toEqual(f.min);
  });
});

// FB12-M1: the detailed builds came only right in front of the camera: any late frame raised their thresholds to 1,200 px.
describe('the detail governors', () => {
  const run = (frames: number, ms: number, drawn: number, from: Governed = { px: FULL_FROM_PX, forVertices: false }) => {
    let g = from;
    for (let i = 0; i < frames; i++) g = governFull(g, ms, drawn, 'auto');
    return g;
  };

  it('keeps the full builds from 40 px while frames run late for something other than the figures', () => {
    expect(run(600, 33, 2_000_000).px).toBe(FULL_FROM_PX);
    let fine = FINE_FROM_PX;
    for (let i = 0; i < 600; i++) fine = governFine(fine, 33, 2_000_000);
    expect(fine).toBe(FINE_FROM_PX);
  });

  it('raises them for late frames only up to 160 px, for too many vertices further', () => {
    const late = run(600, 33, FIGURE_VERTEX_BUDGET * 0.5);
    expect(late.px).toBe(FULL_PX_MAX);
    expect(late.forVertices).toBe(false);
    const over = run(600, 16, FIGURE_VERTEX_BUDGET * 1.5);
    expect(over.px).toBe(FINE_PX_MAX);
    expect(over.forVertices).toBe(true);
  });

  it('comes back down once frames are on time or the figures light', () => {
    const late = run(600, 33, FIGURE_VERTEX_BUDGET * 0.5);
    expect(run(2000, 16, FIGURE_VERTEX_BUDGET * 0.5, late).px).toBe(FULL_FROM_PX);
    // Still late, but the figures are now light (the camera moved away): coming down as well.
    expect(run(2000, 33, 1_000_000, late).px).toBe(FULL_FROM_PX);
    // Raised for the vertices: down only below 70 % of the budget.
    const over = run(600, 16, FIGURE_VERTEX_BUDGET * 1.5);
    expect(run(2000, 16, FIGURE_VERTEX_BUDGET * 0.8, over).px).toBe(FINE_PX_MAX * 1);
    expect(run(3000, 16, FIGURE_VERTEX_BUDGET * 0.5, over).px).toBe(FULL_FROM_PX);
  });

  it('holds 40 px whatever the frames when the model detail is set by hand', () => {
    expect(governFull({ px: 900, forVertices: true }, 50, FIGURE_VERTEX_BUDGET * 2, 'high')).toEqual({ px: FULL_FROM_PX, forVertices: false });
  });
});

// User test 2026-12-12 (S1, M1): the detailed models came in far too late; how far is now each member's own setting.
describe('the figure detail distance', () => {
  it('draws the detailed builds from twice as far by default, and as far as the setting says', () => {
    expect(DETAIL_DISTANCE_DEFAULT).toBe(2);
    expect(fullFloorPx(DETAIL_DISTANCE_DEFAULT)).toBe(FULL_FROM_PX / 2);
    expect(fineFloorPx(DETAIL_DISTANCE_DEFAULT)).toBe(FINE_FROM_PX / 2);
    // A figure 25 px long: its coarse build at the old thresholds, its full build at the default distance.
    expect(detailLevel(25, FULL_FROM_PX)).toBe(1);
    expect(detailLevel(25, fullFloorPx(2))).toBe(0);
    // At 4x it keeps the full build down to 10 px; at 0.5x only from 80 px.
    expect(detailLevel(10, fullFloorPx(4))).toBe(0);
    expect(detailLevel(60, fullFloorPx(0.5))).toBe(1);
    // A heavy model's own finest threshold scales with the setting too.
    expect(fineFromFor(fineFloorPx(2), 160)).toBe(80);
    expect(fineFromFor(fineFloorPx(2), 0)).toBe(40);
  });

  it('keeps the setting within its range', () => {
    expect(clampDistance(10, distanceMax(false))).toBe(DETAIL_DISTANCE_MAX);
    expect(clampDistance(100)).toBe(DETAIL_DISTANCE_MAX_APP);
    expect(clampDistance(0)).toBe(DETAIL_DISTANCE_MIN);
    expect(clampDistance('far')).toBe(DETAIL_DISTANCE_DEFAULT);
    expect(clampDistance(Number.NaN)).toBe(DETAIL_DISTANCE_DEFAULT);
  });

  it('caps a browser, never the app: the app (host or member) goes as far as its hardware lets the governors go', () => {
    // 2026-12-12 rule: limits per kind of viewer - a browser is capped so it does not crash, the app only by its hardware.
    expect(distanceMax(false)).toBe(4);
    expect(distanceMax(true)).toBeGreaterThan(distanceMax(false));
    expect(clampDistance(12, distanceMax(true))).toBe(12);
    expect(clampDistance(12, distanceMax(false))).toBe(4);
    // At the app's top every unit more than a few pixels wide is drawn in full; the frame governors decide the rest.
    expect(fullFloorPx(DETAIL_DISTANCE_MAX_APP)).toBeLessThanOrEqual(2.5);
    // A browser member's distance sent to an app host is taken as it is (the host is never capped for it).
    expect(clampDistance(4)).toBe(4);
  });

  it('starts the governors from the setting, and says honestly when they hold it lower', () => {
    const floor = fullFloorPx(3);
    let g: Governed = { px: FULL_FROM_PX, forVertices: false };
    // Frames on time, light figures: down to the setting's threshold (from the old 40 px too).
    for (let i = 0; i < 3000; i++) g = governFull(g, 16, 1_000_000, 'auto', floor);
    expect(g.px).toBeCloseTo(floor, 6);
    expect(effectiveDistance(3, g.px)).toBeCloseTo(3, 6);
    expect(distanceLowered(3, effectiveDistance(3, g.px))).toBe(false);
    // Too many vertices: raised, and the distance in force shown lower.
    for (let i = 0; i < 20; i++) g = governFull(g, 16, FIGURE_VERTEX_BUDGET * 1.5, 'auto', floor);
    const now = effectiveDistance(3, g.px);
    expect(now).toBeLessThan(1);
    expect(distanceLowered(3, now)).toBe(true);
    // A setting moved further while held: the threshold starts from the new one, never below it.
    expect(governFull({ px: 5, forVertices: false }, 16, 0, 'auto', floor).px).toBe(floor);
    expect(governFine(5, 16, 0, fineFloorPx(3))).toBe(fineFloorPx(3));
    // Set by hand ("Model detail" high or highest): the setting's threshold, whatever the frames.
    expect(governFull({ px: 900, forVertices: true }, 50, FIGURE_VERTEX_BUDGET * 2, 'high', floor).px).toBe(floor);
  });

  it("does not raise the GPU tracks' threshold for a hitch, only for frames that keep running late", () => {
    const floor = fullFloorPx(2);
    let px = floor;
    // A hitch: late, but for less than the hold.
    for (let i = 0; i < 10; i++) px = governGpuFull(px, 40, i * 16, 'auto', floor);
    expect(px).toBe(floor);
    // Late for over the hold: raised, at most to 160 px.
    for (let i = 0; i < 2000; i++) px = governGpuFull(px, 40, GPU_LATE_HOLD_MS + i * 16, 'auto', floor);
    expect(px).toBe(FULL_PX_MAX);
    // On time again: back down to the setting.
    for (let i = 0; i < 2000; i++) px = governGpuFull(px, 16, 0, 'auto', floor);
    expect(px).toBe(floor);
    expect(governGpuFull(120, 40, 10_000, 'highest', floor)).toBe(floor);
  });
});
