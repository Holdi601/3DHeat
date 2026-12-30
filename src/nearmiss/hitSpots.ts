/**
 * The hits shown beside the near misses (docs/near-misses.md, "Under fire" and "Missed vs hit"): each hit once, as the
 * vehicle analysis reads them (`vehicle/hits.ts`), at its target or its shooter. The rows' event kinds alone cannot
 * say it: World of Warships writes one hit as the shell's end, the damage done and the damage taken, two of them on the
 * shooter's rows, War Thunder on a `shot`, and a flash that blinds is damage as well.
 */

import type { Dataset } from '../state/types';
import { rowReader } from '../data/packed';
import { dataToWorld } from '../render/pose';
import { sliced, sliceBudget, WAIT, type SliceJob } from '../data/slices';
import { hitsOfSteps, hitsReady } from '../vehicle/hits';
import { placesSteps } from '../vehicle/places';

export interface HitSpots {
  /** Per hit its dataset row; rows may hold several. */
  rows: Uint32Array;
  /** Per hit where its target and its shooter were (x, y, z in the world, target first); NaN where not known. */
  xyz: Float32Array;
}

/** Where a row says its shooter stood, in the world; null where no such columns are. */
function shooterPlaceOf(d: Dataset): ((r: number) => [number, number, number] | null) | null {
  const col = (n: string) => {
    const a = d.attrs.find((x) => x.name.toLowerCase() === n.toLowerCase() && x.kind === 'number');
    return a && rowReader(a);
  };
  for (const [a, b, c] of [['fromX', 'fromY', 'fromZ'], ['attackerX', 'attackerY', 'attackerZ']]) {
    const x = col(a), y = col(b), z = col(c);
    if (x && y && z)
      return (r) => {
        const p = { x: x(r), y: y(r), z: z(r) };
        if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) return null;
        const w = dataToWorld(p, d.axes);
        return [w.x, w.y, w.z];
      };
  }
  return null;
}

const cache = new WeakMap<Dataset, HitSpots>();
const jobs = new WeakMap<Dataset, SliceJob<HitSpots>>();

function* steps(d: Dataset): SliceJob<HitSpots> {
  if (sliceBudget.ms !== Infinity) while (!hitsReady(d)) yield WAIT;
  const set = yield* hitsOfSteps(d);
  const places = yield* placesSteps(d, set);
  const hits = set.hits.filter((h) => h.kind === 'hit' && h.row >= 0 && h.row < d.count);
  const xyz = new Float32Array(hits.length * 6);
  const said = shooterPlaceOf(d);
  hits.forEach((h, i) => {
    xyz.set(places.xyz.subarray(h.id * 6, h.id * 6 + 6), i * 6);
    // The hit's own word for it, before the nearest sample of the shooter's track.
    const from = h.side === 'victim' ? said?.(h.row) : null;
    if (from) xyz.set(from, i * 6 + 3);
  });
  return { rows: Uint32Array.from(hits, (h) => h.row), xyz };
}

/** The dataset's hits for this frame: null while they are worked out, a slice a frame. */
export function hitSpotsSoon(d: Dataset): HitSpots | null {
  return sliced(cache, jobs, d, () => steps(d)) ?? null;
}
