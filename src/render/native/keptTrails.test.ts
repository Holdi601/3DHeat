import { describe, expect, it } from 'vitest';
import type { MotionSample } from '../../figures/motion';
import { PacketWriter, SECTION } from './framePacket';
import { KeptTrails, TRAIL_POINT_FLOATS, type TrailCurve } from './keptTrails';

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
  const c: TrailCurve = {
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
  return c;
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
