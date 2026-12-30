/** Doorways from the level's own door leaves, where it names them (`floor.ts` finds the openings without a door). */

import type { Shape } from './sight';
import type { Door, V3 } from './types';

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
