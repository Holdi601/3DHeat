/**
 * Doorways: from the level's own door leaves where it names them, else from the shape of the walls along the ways
 * people walked - a short narrow place with room before and behind it and something over it.
 */

import type { Shape, Sight } from './sight';
import type { Door, Track, V3 } from './types';

/** A level part that is a door's leaf: its door's name, else null. Exporters write `... door <name>`. */
export function doorOfPart(part: string): string | null {
  const m = /^(?:structure|ground):.* door ([^\s]+)/i.exec(part);
  return m ? m[1] : null;
}

/** The footprint of a leaf: the narrowest upright box round it. */
function footprint(tris: Float32Array): { at: V3; along: [number, number]; width: number; thick: number; height: number } | null {
  let y0 = Infinity;
  let y1 = -Infinity;
  for (let i = 1; i < tris.length; i += 3) {
    y0 = Math.min(y0, tris[i]);
    y1 = Math.max(y1, tris[i]);
  }
  let best: { a: number; u0: number; u1: number; v0: number; v1: number } | null = null;
  for (let deg = 0; deg < 180; deg += 1) {
    const a = (deg * Math.PI) / 180;
    const c = Math.cos(a);
    const s = Math.sin(a);
    let u0 = Infinity;
    let u1 = -Infinity;
    let v0 = Infinity;
    let v1 = -Infinity;
    for (let i = 0; i < tris.length; i += 3) {
      const u = tris[i] * c + tris[i + 2] * s;
      const v = -tris[i] * s + tris[i + 2] * c;
      if (u < u0) u0 = u;
      if (u > u1) u1 = u;
      if (v < v0) v0 = v;
      if (v > v1) v1 = v;
    }
    if (!best || v1 - v0 < best.v1 - best.v0 - 1e-6) best = { a, u0, u1, v0, v1 };
  }
  if (!best) return null;
  const c = Math.cos(best.a);
  const s = Math.sin(best.a);
  const u = (best.u0 + best.u1) / 2;
  const v = (best.v0 + best.v1) / 2;
  return { at: [u * c - v * s, y0, u * s + v * c], along: [c, s], width: best.u1 - best.u0, thick: best.v1 - best.v0, height: y1 - y0 };
}

/** The level's doors: one doorway per leaf, a double door's two leaves one doorway. */
export function levelDoors(leaves: Shape['leaves']): Door[] {
  const out: Door[] = [];
  for (const l of leaves) {
    const f = footprint(l.tris);
    // A cupboard's door is no doorway.
    if (!f || f.height < 1.6 || f.width < 0.55 || f.width > 3.5) continue;
    out.push({ name: l.name, source: 'level', at: f.at, along: f.along, through: [-f.along[1], f.along[0]], width: f.width, leaves: [l.name] });
  }
  for (let i = 0; i < out.length; i++) {
    for (let j = out.length - 1; j > i; j--) {
      const a = out[i];
      const b = out[j];
      const dx = b.at[0] - a.at[0];
      const dz = b.at[2] - a.at[2];
      const lat = dx * a.along[0] + dz * a.along[1];
      const off = Math.abs(dx * a.through[0] + dz * a.through[1]);
      const par = Math.abs(a.along[0] * b.along[0] + a.along[1] * b.along[1]);
      if (par < 0.97 || off > 0.25 || Math.abs(b.at[1] - a.at[1]) > 0.4 || Math.abs(lat) > (a.width + b.width) / 2 + 0.25) continue;
      const lo = Math.min(-a.width / 2, lat - b.width / 2);
      const hi = Math.max(a.width / 2, lat + b.width / 2);
      const m = (lo + hi) / 2;
      a.at = [a.at[0] + a.along[0] * m, Math.min(a.at[1], b.at[1]), a.at[2] + a.along[1] * m];
      a.width = hi - lo;
      a.leaves = [...a.leaves, ...b.leaves];
      out.splice(j, 1);
    }
  }
  return out;
}

const NARROW = [0.65, 2.3] as const;
/** How much wider it is before and behind a doorway, and how far that is looked at, m. */
const WIDER = 0.7;
const BESIDE = 0.8;

/** Doorways by the walls along people's ways; `feet` how far below a recorded position the floor is. */
export function shapeDoors(tracks: readonly Track[], sight: Sight, feet: number, known: readonly Door[]): Door[] {
  if (!sight.index) return [];
  const tried = new Set<string>();
  const found: { at: V3; along: [number, number]; width: number }[] = [];
  const side = (o: V3, u: [number, number], max: number) => sight.reach(o, [u[0], 0, u[1]], max, -Infinity, -1);
  const width = (o: V3, u: [number, number]): [number, number] => [side(o, [-u[0], -u[1]], 3), side(o, u, 3)];
  const up = (o: V3) => sight.reach(o, [0, 1, 0], 6, -Infinity, -1);
  for (const tr of tracks) {
    let lx = NaN;
    let lz = NaN;
    for (let i = 0; i < tr.t.length; i++) {
      const x = tr.p[i * 3];
      const z = tr.p[i * 3 + 2];
      const dx = x - lx;
      const dz = z - lz;
      const d = Math.hypot(dx, dz);
      if (d < 0.25) continue;
      const px = lx;
      const pz = lz;
      lx = x;
      lz = z;
      if (!(d < 3)) continue;
      const f: [number, number] = [dx / d, dz / d];
      const y = tr.p[i * 3 + 1] - feet + 1.2;
      for (let k = 0; k < d; k += 0.25) {
        const o: V3 = [px + f[0] * k, y, pz + f[1] * k];
        const dirBin = Math.round((((Math.atan2(f[1], f[0]) + 2 * Math.PI) % Math.PI) / Math.PI) * 8) % 8;
        const key = `${Math.round(o[0] / 0.25)},${Math.round(o[1])},${Math.round(o[2] / 0.25)},${dirBin}`;
        if (tried.has(key)) continue;
        tried.add(key);
        // Nothing low overhead: the street or a hall, no doorway, and no need to look sideways.
        if (up(o) > 1.9) continue;
        // The narrowest way across, the walker may come at a slant.
        let best: { w: number; l: number; u: [number, number] } | null = null;
        const a0 = Math.atan2(f[0], -f[1]);
        for (let a = -40; a <= 40; a += 10) {
          const u: [number, number] = [Math.cos(a0 + (a * Math.PI) / 180), Math.sin(a0 + (a * Math.PI) / 180)];
          const [l, r] = width(o, u);
          if (l + r < (best?.w ?? Infinity) - 0.01) best = { w: l + r, l, u };
        }
        if (!best || best.w < NARROW[0] || best.w > NARROW[1]) continue;
        const u = best.u;
        const n: [number, number] = [-u[1], u[0]];
        const mid: V3 = [o[0] + u[0] * (best.w / 2 - best.l), y, o[2] + u[1] * (best.w / 2 - best.l)];
        const before = width([mid[0] - n[0] * BESIDE, y, mid[2] - n[1] * BESIDE], u);
        const after = width([mid[0] + n[0] * BESIDE, y, mid[2] + n[1] * BESIDE], u);
        if (before[0] + before[1] < best.w + WIDER || after[0] + after[1] < best.w + WIDER) continue;
        const top = up(mid);
        if (top > 1.9) continue; // over 3.1 m above the floor: a gap, not a doorway
        found.push({ at: [mid[0], y - 1.2, mid[2]], along: u, width: best.w });
      }
    }
  }
  const groups: { at: V3; along: [number, number]; width: number; n: number }[] = [];
  for (const g of found) {
    const near = groups.find((q) => Math.hypot(q.at[0] - g.at[0], q.at[2] - g.at[2]) < 0.8 && Math.abs(q.at[1] - g.at[1]) < 1);
    if (!near) {
      groups.push({ ...g, at: [...g.at], n: 1 });
      continue;
    }
    near.n++;
    for (const k of [0, 1, 2]) near.at[k] += (g.at[k] - near.at[k]) / near.n;
    if (g.width < near.width) {
      near.width = g.width;
      near.along = g.along;
    }
  }
  const free = groups.filter((g) => !known.some((d) => Math.hypot(d.at[0] - g.at[0], d.at[2] - g.at[2]) < Math.max(1, d.width / 2 + 0.4) && Math.abs(d.at[1] - g.at[1]) < 1.5));
  return free.map((g, i) => ({ name: `#${i + 1}`, source: 'shape', at: g.at, along: g.along, through: [-g.along[1], g.along[0]], width: g.width, leaves: [] }));
}
