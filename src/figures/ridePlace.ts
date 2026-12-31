/**
 * Where a rider's figure is drawn: inside the vehicle they sit in, whatever their own row says of the moment. Arma 3
 * places a rider and their vehicle at slightly different moments (1 m apart mostly, 9 m at speed), so riders ran beside
 * their truck; Squad has no row of a passenger until they get out.
 */

import type { Seats } from './cabin';

/** The vehicle as drawn: its place, which way it faces (as `poseFrame`'s frame), its figure's box (forward, up, right) and its scale. */
export interface RideVehicle {
  o: ArrayLike<number>;
  f: ArrayLike<number>;
  r: ArrayLike<number>;
  min: ArrayLike<number>;
  max: ArrayLike<number>;
  scale: number;
}

/** The share of the vehicle's length and width a rider is kept in. */
const LONG = 0.32;
const WIDE = 0.26;
/** A place this near the vehicle's own, in its metres, is no seat: the file has the vehicle's place for the rider. */
const SAME = 0.15;

/**
 * The rider's place in the vehicle's own frame, metres forward and right: their own where the row has one inside the
 * vehicle, brought inside where it lies out of it, and for one without a place of their own the `nth` of the figure's
 * seats (`cabin.ts` `seatsOf`). Null: under its roof, or it has no such seat to be seen.
 */
export function ridePlace(v: RideVehicle, own: ArrayLike<number> | null, nth: number, seats: Seats, out: [number, number]): [number, number] | null {
  const { min, max, scale } = v;
  if (own && !seats.behind) {
    const long = Math.max(0.3, (max[0] - min[0]) * LONG);
    // Astride a quad or a motorcycle: one behind the other.
    const wide = max[2] - min[2] < 1.45 ? 0 : Math.max(0.2, (max[2] - min[2]) * WIDE);
    const mid = (max[0] + min[0]) / 2;
    const side = (max[2] + min[2]) / 2;
    const dx = (own[0] - v.o[0]) / scale;
    const dz = (own[2] - v.o[2]) / scale;
    const ahead = dx * v.f[0] + dz * v.f[2];
    const right = dx * v.r[0] + dz * v.r[2];
    if (Math.hypot(ahead, right) >= SAME) {
      out[0] = Math.max(mid - long, Math.min(mid + long, ahead));
      out[1] = Math.max(side - wide, Math.min(side + wide, right));
      return out;
    }
  }
  const s = nth < seats.cab ? undefined : seats.open[nth - seats.cab];
  if (!s) return null;
  [out[0], out[1]] = s;
  return out;
}

/**
 * Every one of `tracks` who is in a vehicle (`FigureReplay.aboard`) at their seat, by the vehicle's own place in the
 * list; one inside it at the vehicle. `sits`: they are seen sitting, their eyes lower than on their feet.
 */
export function seatedTracks(tracks: { person: number; x: number; y: number; z: number; sits?: boolean }[], aboard: ReadonlyMap<number, { carrier: number; by: ArrayLike<number> }>): void {
  const at = new Map<number, (typeof tracks)[number]>();
  for (const x of tracks) at.set(x.person, x);
  // The places first: a carrier may ride itself (its box is the vehicle's all the same).
  const moved: [(typeof tracks)[number], number, number, number, boolean][] = [];
  for (const [p, { carrier, by }] of aboard) {
    const me = at.get(p);
    const v = at.get(carrier);
    if (me && v && me !== v) moved.push([me, v.x + by[0], v.y + by[1], v.z + by[2], !!(by[0] || by[1] || by[2])]);
  }
  for (const [me, x, y, z, sits] of moved) {
    [me.x, me.y, me.z] = [x, y, z];
    if (sits) me.sits = true;
  }
}
