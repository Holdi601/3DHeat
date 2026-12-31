/**
 * Near misses round a unit (the unit heat map, docs/near-misses.md): each miss where its path came closest, at its
 * true offset from the unit's centre in the unit's own frame (x forward, y up, z right, metres: the frame the hits
 * are drawn in), so they turn with the hull as the hits do; a shot that landed short on the ground round it. Each
 * point carries how crowded its neighbourhood is (0..1), for the heat colour. A miss never lies on the armour: it is
 * drawn in the air round the figure, apart from the hits.
 */

import type { Vec3 } from '../race/geometry';
import type { NearMiss } from './model';

/** What the Vehicles filters pick: the lists the hits are picked by, and the area with whose place counts in it. */
export interface UnitPick {
  matches: readonly string[] | null;
  shooters: readonly string[] | null;
  weapons: readonly string[] | null;
  areaBy: 'victim' | 'shooter';
}

/**
 * The near misses of a unit (of every person for a person's figure) that the filters of its hits let through: with one
 * match or one gun picked, all the others' misses stood round the hits of that one.
 */
export function missesOnUnit(misses: readonly NearMiss[], vehicle: string, figure: string | null, f: UnitPick, keep: ((x: number, y: number, z: number) => boolean) | null): NearMiss[] {
  const ms = f.matches && new Set(f.matches), ss = f.shooters && new Set(f.shooters), ws = f.weapons && new Set(f.weapons);
  return misses.filter((m) => {
    if (figure !== 'soldier' && m.vehicle !== vehicle) return false;
    if ((ms && !ms.has(m.match)) || (ss && !ss.has(m.shooter)) || (ws && !ws.has(m.weaponSaid))) return false;
    const p = keep && (f.areaBy === 'shooter' ? m.from : m.at);
    return !keep || (!!p && keep(p[0], p[1], p[2]));
  });
}

export interface UnitMiss {
  miss: NearMiss;
  /** Where it is drawn, in the figure's frame (m). */
  p: Vec3;
  /** On the ground (a short shot's impact). */
  ground: boolean;
  /** How crowded its neighbourhood is, 0..1 (the most crowded 1). */
  heat: number;
}

/**
 * The misses with an offset, placed round a figure whose centre is `centre` and whose ground is at `groundY`.
 * `radius`: the neighbourhood the heat counts in (m); 0 picks one from how far the misses spread.
 */
export function unitMisses(misses: readonly NearMiss[], o: { centre: Vec3; groundY: number; radius?: number }): UnitMiss[] {
  const out: UnitMiss[] = [];
  for (const m of misses) {
    if (!m.local) continue;
    const ground = m.kind === 'short';
    const p: Vec3 = [o.centre[0] + m.local[0], ground ? o.groundY : o.centre[1] + m.local[1], o.centre[2] + m.local[2]];
    out.push({ miss: m, p, ground, heat: 0 });
  }
  if (!out.length) return out;
  let r = o.radius ?? 0;
  if (!(r > 0)) {
    // A tenth of the misses' typical distance from the centre, 5 cm to 5 m.
    const ds = out.map((u) => Math.hypot(u.p[0] - o.centre[0], u.p[1] - o.centre[1], u.p[2] - o.centre[2])).sort((a, b) => a - b);
    r = Math.max(0.05, Math.min(5, ds[ds.length >> 1] * 0.12));
  }
  densities(out, r);
  return out;
}

/** Each point's neighbours within `r` (a grid of cells r wide, so thousands stay quick), scaled so the most crowded is 1. */
function densities(pts: UnitMiss[], r: number): void {
  const cell = new Map<string, number[]>();
  const key = (x: number, y: number, z: number) => `${x},${y},${z}`;
  const ci = (v: number) => Math.floor(v / r);
  pts.forEach((u, i) => {
    const k = key(ci(u.p[0]), ci(u.p[1]), ci(u.p[2]));
    let l = cell.get(k);
    if (!l) cell.set(k, (l = []));
    l.push(i);
  });
  const r2 = r * r;
  let most = 0;
  const n = new Float64Array(pts.length);
  pts.forEach((u, i) => {
    const [x, y, z] = [ci(u.p[0]), ci(u.p[1]), ci(u.p[2])];
    let c = 0;
    for (let a = -1; a <= 1; a++)
      for (let b = -1; b <= 1; b++)
        for (let e = -1; e <= 1; e++) {
          const l = cell.get(key(x + a, y + b, z + e));
          if (!l) continue;
          for (const j of l) {
            const q = pts[j].p;
            const d2 = (q[0] - u.p[0]) ** 2 + (q[1] - u.p[1]) ** 2 + (q[2] - u.p[2]) ** 2;
            // A smooth falloff: one at the point, none at r.
            if (d2 < r2) c += 1 - d2 / r2;
          }
        }
    n[i] = c;
    if (c > most) most = c;
  });
  pts.forEach((u, i) => (u.heat = most > 0 ? n[i] / most : 1));
}

/** The box the misses span round the figure (for framing the camera wide enough), or null when none. */
export function missBounds(pts: readonly UnitMiss[]): { min: Vec3; max: Vec3 } | null {
  if (!pts.length) return null;
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const u of pts)
    for (let k = 0; k < 3; k++) {
      if (u.p[k] < min[k]) min[k] = u.p[k];
      if (u.p[k] > max[k]) max[k] = u.p[k];
    }
  return { min, max };
}
