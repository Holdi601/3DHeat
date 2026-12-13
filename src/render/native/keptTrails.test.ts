import { describe, expect, it } from 'vitest';
import type { MotionSample } from '../../figures/motion';
import { PacketWriter, SECTION } from './framePacket';
import type { Dataset } from '../../state/types';
import { SampleCurve, SampleCurves } from '../sampleTrailCurve';
import { arrayCurve, KeptTrails, TRAIL_POINT_FLOATS, type ArrayCurve, type TrailCurve } from './keptTrails';

/**
 * Units moving along x at their own speed, a knot a second (person 1 with a break at 7 s), the
 * curve straight between knots: what `MotionModel` gives the trails.
 */
function curve(persons: number, knots: number): TrailCurve {
  const start = new Int32Array(persons + 1);
  const times: number[] = [];
  const end: number[] = [];
  for (let p = 0; p < persons; p++) {
    start[p] = times.length;
    for (let k = 0; k < knots; k++) {
      times.push(k);
      end.push(k === knots - 1 || (p === 1 && k === 7) ? 1 : 0);
    }
  }
  start[persons] = times.length;
  const c: ArrayCurve = {
    start,
    times: Float64Array.from(times),
    end: Uint8Array.from(end),
    knotAt(p, t) {
      let k = -1;
      for (let i = start[p]; i < start[p + 1]; i++) if (times[i] <= t) k = i;
      return k;
    },
    evaluate(k: number, t: number, out: MotionSample) {
      const p = start.findIndex((s, i) => k >= s && k < start[i + 1]);
      const tk = c.end[k] ? times[k] : t;
      out.x = tk * (p + 1);
      out.y = p;
      out.z = 0;
    },
  };
  return arrayCurve(c);
}

/** The viewport's side (`trailkeep.rs`): the section applied, the frame's lines out. */
class Viewport {
  units = new Map<number, number[][]>();
  apply(bytes: Uint8Array): number[] {
    const u32 = new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
    const f32 = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
    let at = 4;
    const out: number[] = [];
    for (let s = 0; s < u32[3]; s++) {
      const tag = u32[at];
      const len = u32[at + 1];
      at += 2;
      if (tag !== SECTION.trails) {
        at += len;
        continue;
      }
      const count = u32[at++];
      const now = f32[at++];
      const next = new Map<number, number[][]>();
      const points = (n: number) => {
        const list: number[][] = [];
        for (let i = 0; i < n; i++, at += TRAIL_POINT_FLOATS) list.push([...f32.subarray(at, at + TRAIL_POINT_FLOATS)]);
        return list;
      };
      for (let i = 0; i < count; i++) {
        const [person, again] = [u32[at], u32[at + 1]];
        const [r, g, b, scale, secs] = f32.subarray(at + 2, at + 7);
        const drop = u32[at + 7];
        at += 8;
        let pts = again ? [] : (this.units.get(person) ?? []);
        pts = pts.slice(Math.min(drop, pts.length));
        pts.push(...points(u32[at++]));
        const head = points(u32[at++]);
        const alpha = (t: number) => Math.min(1, Math.max(0, 1 - (now - t) / secs)) * scale;
        const all = [...pts, ...head];
        for (let k = 1; k < all.length; k++) {
          if (!all[k][4]) continue;
          for (const v of [all[k - 1], all[k]]) out.push(v[0], v[1], v[2], r, g, b, alpha(v[3]));
        }
        next.set(person, pts);
      }
      this.units = next;
    }
    return out;
  }
}

const writer = new PacketWriter();
/** A frame of `kept` at `t` for persons 0..n-1, as the native renderer writes it. */
function frame(kept: KeptTrails, c: TrailCurve, t: number, persons: number, secs = 3): Uint8Array {
  kept.begin(c, t, 0.25, `${secs}`);
  for (let p = 0; p < persons; p++) kept.unit(p, secs, 1, 0.5, 0.25, 0.8, 0.01, null);
  writer.begin(1);
  writer.open(SECTION.trails);
  kept.write(writer);
  writer.close();
  return writer.view().slice();
}

describe('trails kept in the viewport', () => {
  it('draws what a trail made whole at each frame draws, sending only what changed', () => {
    const c = curve(3, 30);
    const kept = new KeptTrails();
    const view = new Viewport();
    let first = 0;
    let most = 0;
    for (let i = 0, t = 0.3; t < 25; i++, t += 0.137) {
      const bytes = frame(kept, c, t, 3, 6);
      kept.sent();
      const lines = view.apply(bytes);
      if (i === 0) first = bytes.length;
      else most = Math.max(most, bytes.length);
      const fresh = new Viewport().apply(frame(new KeptTrails(), c, t, 3, 6));
      expect(lines.length, `t ${t}`).toBe(fresh.length);
      for (let k = 0; k < lines.length; k++) expect(lines[k], `t ${t} at ${k}`).toBeCloseTo(fresh[k], 4);
    }
    // A frame carries a few points a unit, not its trail: less than a trail made whole.
    expect(first).toBeGreaterThan(0);
    expect(most).toBeLessThan(frame(new KeptTrails(), c, 20, 3, 6).length / 2);
  });

  it('stays right when packets are dropped before they went, and when played backwards', () => {
    const c = curve(3, 30);
    const kept = new KeptTrails();
    const view = new Viewport();
    const times = [1, 1.4, 2.2, 3.9, 4.1, 6.5, 6.6, 3.2, 3.3, 9.9, 10.2, 20.5, 2, 2.1];
    times.forEach((t, i) => {
      const bytes = frame(kept, c, t, 3);
      // Every third packet dropped (too many in flight): it never reaches the viewport.
      if (i % 3 === 2) return;
      kept.sent();
      const lines = view.apply(bytes);
      const fresh = new Viewport().apply(frame(new KeptTrails(), c, t, 3));
      expect(lines.length, `t ${t}`).toBe(fresh.length);
      for (let k = 0; k < lines.length; k++) expect(lines[k], `t ${t} at ${k}`).toBeCloseTo(fresh[k], 4);
    });
  });

  it('lets a unit not drawn go, and sends everything again to a viewport made again', () => {
    const c = curve(2, 30);
    const kept = new KeptTrails();
    const view = new Viewport();
    view.apply(frame(kept, c, 5, 2));
    kept.sent();
    expect(view.units.size).toBe(2);
    view.apply(frame(kept, c, 5.1, 1));
    kept.sent();
    expect(view.units.size).toBe(1);
    // Drawn again: whole.
    view.apply(frame(kept, c, 5.2, 2));
    kept.sent();
    const fresh = new Viewport().apply(frame(new KeptTrails(), c, 5.2, 2));
    expect(view.apply(frame(kept, c, 5.2, 2))).toEqual(fresh);
    kept.sent();
    // A new viewport holds nothing: the next packet brings every trail whole.
    kept.reset();
    const again = new Viewport();
    expect(again.apply(frame(kept, c, 5.3, 2)).length).toBe(new Viewport().apply(frame(new KeptTrails(), c, 5.3, 2)).length);
  });
});

describe('a trail of a unit standing still', () => {
  // The check reads from the newest point back and stops once the unit moved (capacity benchmark 2026-12-13):
  // a move at the trail's oldest end still counts, a unit that never moved draws none.
  it('is left out; a unit that moved early in its trail is drawn', () => {
    const start = Int32Array.from([0, 20, 40]);
    const times = Float64Array.from([...Array(20).keys(), ...Array(20).keys()].map((k) => k * 0.25));
    const c: ArrayCurve = {
      start,
      times,
      end: new Uint8Array(40),
      knotAt(p, t) {
        let k = -1;
        for (let i = start[p]; i < start[p + 1]; i++) if (times[i] <= t) k = i;
        return k;
      },
      evaluate(k: number, t: number, out: MotionSample) {
        // Person 0 moves for its first half second, then stands; person 1 never moves.
        out.x = k < 20 ? Math.min(t, 0.5) * 10 : 3;
        out.y = 0;
        out.z = 0;
      },
    };
    const kept = new KeptTrails();
    kept.begin(arrayCurve(c), 3, 0.25, '4');
    expect(kept.unit(0, 4, 1, 1, 1, 1, 0.01, null)).toBe(true);
    expect(kept.unit(1, 4, 1, 1, 1, 1, 0.01, null)).toBe(false);
    expect(kept.drawn).toBe(1);
  });
});

/** `persons` walking along x, a sample every `dt` s from 0 to `secs`, in time order; each row `copies` times (a load repeated). */
function walkers(persons: number, secs: number, dt: number, copies = 1): Dataset {
  const rows: [number, number][] = [];
  for (let t = 0; t <= secs + 1e-9; t += dt) for (let p = 0; p < persons; p++) for (let c = 0; c < copies; c++) rows.push([t, p]);
  const n = rows.length;
  const lifetime = new Float32Array(n).fill(dt);
  // The last samples: nothing follows.
  for (let i = n - persons * copies; i < n; i++) lifetime[i] = -1;
  return {
    count: n,
    time: Float32Array.from(rows.map((r) => r[0])),
    personId: Uint32Array.from(rows.map((r) => r[1])),
    px: Float32Array.from(rows.map(([t, p]) => t * (p + 1))),
    py: Float32Array.from(rows.map(([, p]) => p)),
    pz: Float32Array.from(rows.map(([t]) => Math.sin(t))),
    personLabels: Array.from({ length: persons }, (_, p) => `p${p}`),
    personShared: null,
    sessionId: null,
    lifetime,
    axes: undefined,
  } as unknown as Dataset;
}

/** A frame of trails from the samples, as the engine writes it without a motion model (`engine.keepTrails`). */
function sampleFrame(kept: KeptTrails, curves: SampleCurves, d: Dataset, t: number, persons: number, secs = 3): Uint8Array {
  const c = curves.at(d, t, secs, -1, 0.04);
  kept.begin(c, t, Number.POSITIVE_INFINITY, `${secs}`);
  for (let p = 0; p < persons; p++) kept.unit(p, secs, 1, 0.5, 0.25, 0.8, 0.01, null);
  writer.begin(1);
  writer.open(SECTION.trails);
  kept.write(writer);
  writer.close();
  return writer.view().slice();
}

// Capacity benchmark 2026-12-13: a load past the motion model's rows (the figure overlay of 20 million rows) had its
// trails made sample to sample and sent whole every frame, about 800 kB. They are kept by the viewport now too.
describe('trails from the samples, kept in the viewport', () => {
  it('draws what a trail made whole draws, a frame sending only the samples passed', () => {
    const d = walkers(4, 40, 1 / 16);
    const kept = new KeptTrails();
    const curves = new SampleCurves();
    const view = new Viewport();
    let most = 0;
    for (let i = 0, t = 2; t < 30; i++, t += 1 / 60) {
      const bytes = sampleFrame(kept, curves, d, t, 4);
      kept.sent();
      const lines = view.apply(bytes);
      if (i > 0) most = Math.max(most, bytes.length);
      if (i % 97 === 0) {
        const fresh = new Viewport().apply(sampleFrame(new KeptTrails(), new SampleCurves(), d, t, 4));
        expect(lines.length, `t ${t}`).toBe(fresh.length);
        for (let k = 0; k < lines.length; k++) expect(lines[k], `t ${t} at ${k}`).toBeCloseTo(fresh[k], 4);
      }
    }
    const whole = sampleFrame(new KeptTrails(), new SampleCurves(), d, 20, 4).length;
    expect(most).toBeLessThan(whole / 4);
  });

  it('lays its points on the samples and the playhead between two of them', () => {
    const d = walkers(2, 10, 0.5);
    const lines = new Viewport().apply(sampleFrame(new KeptTrails(), new SampleCurves(), d, 5.25, 2));
    const xs = new Set<number>();
    for (let k = 0; k < lines.length; k += 7) xs.add(Math.round(lines[k] * 1000) / 1000);
    // Person 1 (x = 2t): its samples 2.5 s .. 5 s back to the trail's start, and the playhead at x = 10.5.
    for (const x of [5, 6, 7, 8, 9, 10, 10.5]) expect(xs.has(x), `x ${x}`).toBe(true);
  });

  it('keeps one point for the same rows loaded many times over', () => {
    const once = new Viewport().apply(sampleFrame(new KeptTrails(), new SampleCurves(), walkers(3, 20, 1 / 16), 10, 3));
    const many = new Viewport().apply(sampleFrame(new KeptTrails(), new SampleCurves(), walkers(3, 20, 1 / 16, 8), 10, 3));
    expect(many.length).toBe(once.length);
  });

  it('reads a bounded number of rows a frame, the rest in the frames after', () => {
    const d = walkers(400, 60, 1 / 16, 4);
    const c = new SampleCurve(d, -1, 30, 0.04, 50);
    expect(c.advance(50)).toBe(false);
    let frames = 1;
    while (!c.advance(50)) frames++;
    expect(frames).toBeGreaterThan(1);
  });
});
