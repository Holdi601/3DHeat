import type { Bounds } from '../../state/types';
import type { Level } from '../../render/level';

/** The ground box a level covers, on X and Z: a mesh's bounds, a map picture's two anchors spread over its size. */
export function levelBox(l: Level | null): { minX: number; maxX: number; minZ: number; maxZ: number } | null {
  if (!l) return null;
  if (l.kind === 'model') return { minX: l.bounds.minX, maxX: l.bounds.maxX, minZ: l.bounds.minZ, maxZ: l.bounds.maxZ };
  const [a, b] = l.anchors;
  if (a.px === b.px || a.py === b.py) return null;
  const x = (px: number) => a.worldX + ((px - a.px) * (b.worldX - a.worldX)) / (b.px - a.px);
  const z = (py: number) => a.worldZ + ((py - a.py) * (b.worldZ - a.worldZ)) / (b.py - a.py);
  const xs = [x(0), x(l.width)];
  const zs = [z(0), z(l.height)];
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs) };
}

export interface MapCheck {
  /** A level lies under the data. */
  level: boolean;
  /** Share of the positions on the level's ground box (a little margin), null without a level. */
  inside: number | null;
  /** The data's span over the level's: about 1 fits, far over or far under is a unit or a wrong level. */
  ratio: number | null;
  /** Both spans in metres, corner to corner. */
  spans: { data: number; level: number } | null;
  verdict: { inside: 'ok' | 'bad' | null; scale: 'ok' | 'big' | 'small' | null };
}

/** At most this many positions are looked at: enough for a share to a tenth of a percent, quick on any machine. */
const LOOK = 20_000;
/** Part of the level's size a position may lie off its edge and still count as on it (a road out of the map). */
const MARGIN = 0.02;
/** A share on the level from which the data lies on it. */
const ON = 0.95;
/** Data this many times larger than the level, or smaller, is not at the level's scale. */
const BIG = 1.5;
const SMALL = 0.02;

/** Whether the data lies on the level: positions inside its box, and spans of about one size (DESIGN.md R3-14, first version). */
export function mapCheck(px: Float32Array, pz: Float32Array, count: number, data: Bounds, box: ReturnType<typeof levelBox>, unitsPerMetre = 1): MapCheck {
  if (!box || count === 0) return { level: !!box, inside: null, ratio: null, spans: null, verdict: { inside: null, scale: null } };
  const w = box.maxX - box.minX;
  const d = box.maxZ - box.minZ;
  const mx = w * MARGIN;
  const mz = d * MARGIN;
  const step = Math.max(1, Math.floor(count / LOOK));
  let n = 0;
  let on = 0;
  for (let i = 0; i < count; i += step) {
    const x = px[i];
    const z = pz[i];
    if (x !== x || z !== z) continue;
    n++;
    if (x >= box.minX - mx && x <= box.maxX + mx && z >= box.minZ - mz && z <= box.maxZ + mz) on++;
  }
  const inside = n ? on / n : null;
  const span = Math.hypot(data.maxX - data.minX, data.maxZ - data.minZ);
  const level = Math.hypot(w, d);
  const ratio = level > 0 && span > 0 ? span / level : null;
  return {
    level: true,
    inside,
    ratio,
    spans: { data: span / unitsPerMetre, level: level / unitsPerMetre },
    verdict: {
      inside: inside === null ? null : inside >= ON ? 'ok' : 'bad',
      scale: ratio === null ? null : ratio > BIG ? 'big' : ratio < SMALL ? 'small' : 'ok',
    },
  };
}
