import { describe, expect, it } from 'vitest';
import type { MotionSample } from '../../figures/motion';
import { PacketWriter, SECTION } from './framePacket';
import type { Dataset } from '../../state/types';
import { SampleCurve, SampleCurves } from '../sampleTrailCurve';
import { arrayCurve, FILL_POINTS, KeptTrails, type ArrayCurve, type TrailCurve, type TrailEye } from './keptTrails';
import { OwnTrails } from './ownTrails';
import { TrailLines } from './trailLines';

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

/** The viewport's side (`trailkeep.rs`, the same as `TrailLines`): a packet's section applied, the frame's lines out. */
class Viewport {
  readonly lines: TrailLines;
  constructor(most = Infinity) {
    this.lines = new TrailLines(most);
  }
  get units() {
    return this.lines.units;
  }
  apply(bytes: Uint8Array): number[] {
    const n = bytes.byteLength / 4 - 6;
    this.lines.apply(new Uint32Array(bytes.buffer, bytes.byteOffset + 24, n), new Float32Array(bytes.buffer, bytes.byteOffset + 24, n));
    return [...this.lines.data.subarray(0, this.lines.count * 7)];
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

/** Units turning circles of 10, a knot a second for `knots` seconds, cut into 25 pieces each. */
function circling(persons: number, knots: number): TrailCurve {
  const start = Int32Array.from({ length: persons + 1 }, (_, p) => p * knots);
  return arrayCurve({
    start,
    times: Float64Array.from({ length: persons * knots }, (_, k) => k % knots),
    end: Uint8Array.from({ length: persons * knots }, (_, k) => (k % knots === knots - 1 ? 1 : 0)),
    knotAt: (p, t) => (t < 0 ? -1 : start[p] + Math.min(knots - 1, Math.floor(t))),
    evaluate(k: number, t: number, out: MotionSample) {
      const p = Math.floor(k / knots);
      out.x = Math.cos(t + p) * 10 + p * 50;
      out.y = 0;
      out.z = Math.sin(t + p) * 10;
    },
    bends: () => 25,
  });
}

const eyeAt = (x: number, perUnit = 0.0003): TrailEye => ({ x, y: 0, z: 0, perUnit, flat: 0 });

function own(trails: OwnTrails, c: TrailCurve, t: number, persons: number, secs: number, eye?: TrailEye): { count: number; data: Float32Array } {
  trails.kept.begin(c, t, 0.04, '', eye);
  for (let p = 0; p < persons; p++) trails.kept.unit(p, secs, 1, 1, 1, 0.8, 0.01, null);
  trails.draw();
  return { count: trails.lines.count, data: trails.lines.data.slice(0, trails.lines.count * 7) };
}

/** The oldest moment a unit's lines reach, by their alpha. */
const reach = (l: { data: Float32Array }, secs: number) => {
  let least = Infinity;
  for (let i = 6; i < l.data.length; i += 7) least = Math.min(least, l.data[i]);
  return (1 - least / 0.8) * secs;
};

// Order of 2026-12-21: 65,536 points over all units, whole units without a trail past them, and a step that grew
// with the length and cut corners. A trail reaches its set length, whatever it takes.
describe('trails without a most', () => {
  it('reach their whole length for every unit, more points than the old limit held, filled over some frames', () => {
    const c = circling(60, 400);
    const trails = new OwnTrails(Infinity);
    let l = own(trails, c, 350, 60, 300);
    // A frame's work is bounded: the first has the newest part of every unit.
    expect(trails.kept.filling).toBe(true);
    expect(trails.kept.drawn).toBe(60);
    let frames = 1;
    while (trails.kept.filling) {
      l = own(trails, c, 350, 60, 300);
      frames++;
      expect(frames).toBeLessThan(60);
    }
    expect(frames).toBeGreaterThanOrEqual(Math.floor((60 * 300 * 25) / FILL_POINTS));
    expect(l.count / 2).toBeGreaterThan(60 * 300 * 24);
    expect(reach(l, 300)).toBeCloseTo(300, 1);
  });

  it('far off are few lines, none of them off the path by more than cannot be seen', () => {
    const c = circling(1, 100);
    const near = own(new OwnTrails(Infinity), c, 90, 1, 80, eyeAt(12));
    const far = own(new OwnTrails(Infinity), c, 90, 1, 80, eyeAt(2000));
    expect(far.count * 3).toBeLessThan(near.count);
    expect(reach(far, 80)).toBeCloseTo(80, 1);
    // A chord of the circle lies inside it: its middle is what the line cuts off.
    for (let i = 0; i < far.count; i += 2) {
      const [a, b] = [i * 7, i * 7 + 7];
      expect(10 - Math.hypot((far.data[a] + far.data[b]) / 2, (far.data[a + 2] + far.data[b + 2]) / 2)).toBeLessThan(0.61);
    }
  });

  it('played backwards takes points off and puts older ones on instead of starting again', () => {
    const c = circling(3, 100);
    const kept = new KeptTrails();
    const view = new Viewport();
    const at = (k: KeptTrails, t: number) => {
      k.begin(c, t, 0.04, '');
      for (let p = 0; p < 3; p++) k.unit(p, 40, 1, 1, 1, 0.8, 0.01, null);
      writer.begin(1);
      writer.open(SECTION.trails);
      k.write(writer);
      writer.close();
      return writer.view().slice();
    };
    const whole = at(kept, 90);
    view.apply(whole);
    kept.sent();
    for (let t = 89.713; t > 60; t -= 0.7137) {
      const bytes = at(kept, t);
      kept.sent();
      expect(bytes.length).toBeLessThan(whole.length / 10);
      const [got, fresh] = [view.apply(bytes), new Viewport().apply(at(new KeptTrails(), t))];
      expect(got.length).toBe(fresh.length);
      for (let k = 0; k < got.length; k += 5) expect(got[k]).toBeCloseTo(fresh[k], 4);
    }
  });

  it('longer trails set while they are drawn go on backwards from what is there', () => {
    const c = circling(1, 100);
    const trails = new OwnTrails(Infinity);
    expect(reach(own(trails, c, 90, 1, 10), 10)).toBeCloseTo(10, 1);
    expect(reach(own(trails, c, 90, 1, 60), 60)).toBeCloseTo(60, 1);
  });

  it('get coarser in a browser before anything goes missing, and what is missing is counted', () => {
    const c = circling(20, 100);
    const whole = new OwnTrails(Infinity);
    let all = own(whole, c, 90, 20, 80, eyeAt(12));
    while (whole.kept.filling) all = own(whole, c, 90, 20, 80, eyeAt(12));
    const some = new OwnTrails(8000);
    let l = own(some, c, 90, 20, 80, eyeAt(12));
    while (some.kept.filling) l = own(some, c, 90, 20, 80, eyeAt(12));
    expect(all.count).toBeGreaterThan(12_000);
    expect(l.count).toBeLessThanOrEqual(8000);
    expect(some.lines.left).toBe(0);
    expect(reach(l, 80)).toBeCloseTo(80, 1);
    const none = new OwnTrails(100);
    own(none, c, 90, 20, 80, eyeAt(12));
    expect(none.lines.left).toBeGreaterThan(0);
  });

  // 2026-12-21: 300 s of trails of 1,000 units took the browser 18 ms a frame: every chunk of 32 points drew its two
  // ends, and those alone made the whole trail as coarse as they came.
  it('short of room, a browser joins old chunks into blocks and is exact at the unit, coarser the further back', () => {
    const c = circling(4, 400);
    const some = new OwnTrails(3000);
    let l = own(some, c, 390, 4, 300, eyeAt(12));
    const chunks = () => [...some.lines.units.values()].reduce((n, u) => n + u.chunks.length, 0);
    for (let i = 0; i < 40; i++) l = own(some, c, 390, 4, 300, eyeAt(12));
    // 7,500 points a unit: 235 chunks of 32.
    expect(chunks()).toBeLessThan(4 * 50);
    expect(some.lines.left).toBe(0);
    expect(l.count).toBeLessThanOrEqual(3000);
    expect(reach(l, 300)).toBeCloseTo(300, 1);
    // How far a line cuts the circle of unit 0, by its age.
    const cut = (from: number, to: number) => {
      let worst = 0;
      for (let i = 0; i < l.count; i += 2) {
        const [a, b] = [i * 7, i * 7 + 7];
        const age = (1 - l.data[b + 6] / 0.8) * 300;
        if (l.data[a] > 11 || age < from || age > to) continue;
        worst = Math.max(worst, 10 - Math.hypot((l.data[a] + l.data[b]) / 2, (l.data[a + 2] + l.data[b + 2]) / 2));
      }
      return worst;
    };
    expect(cut(0, 5)).toBeLessThan(0.6);
    expect(cut(0, 5)).toBeLessThan(cut(200, 300));
    // Backwards into the blocks and on again: the whole length still, nothing lost.
    for (const t of [380, 300, 330, 390]) {
      for (let i = 0; i < 20; i++) l = own(some, c, t, 4, 300, eyeAt(12));
      expect(reach(l, 300), `${t}`).toBeCloseTo(300, 1);
    }
  });
});
