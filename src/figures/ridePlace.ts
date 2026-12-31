/**
 * Where a rider's figure is drawn: inside the vehicle they sit in, whatever their own row says of the moment. Arma 3
 * places a rider and their vehicle at slightly different moments (1 m apart mostly, 9 m at speed), so riders ran beside
 * their truck; Squad has no row of a passenger until they get out.
 */

import type { Vec3 } from '../race/geometry';

/** The vehicle as drawn: its place, which way it faces (as `poseFrame`'s frame), its figure's box and its scale. */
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
/** The floor's height, as a share of the vehicle's. */
const FLOOR = 0.25;
/** A place this near the vehicle's own, in its metres, is no seat: the file has the vehicle's place for the rider. */
const SAME = 0.15;

/**
 * The rider's place: their own where the row has one inside the vehicle, brought inside where it lies out of it, and
 * for one without a place of their own the `nth` of the seats two abreast from the front. The floor's height where the
 * file has none.
 */
export function ridePlace(v: RideVehicle, own: ArrayLike<number> | null, nth: number, out: Vec3): Vec3 {
  const { min, max, scale } = v;
  const long = Math.max(0.3, (max[0] - min[0]) * LONG);
  const wide = Math.max(0.2, (max[1] - min[1]) * WIDE);
  const mid = (max[0] + min[0]) / 2;
  let ahead = NaN;
  let right = NaN;
  let up = NaN;
  if (own) {
    const dx = (own[0] - v.o[0]) / scale;
    const dz = (own[2] - v.o[2]) / scale;
    ahead = dx * v.f[0] + dz * v.f[2];
    right = dx * v.r[0] + dz * v.r[2];
    up = (own[1] - v.o[1]) / scale;
  }
  if (!Number.isFinite(ahead + right) || Math.hypot(ahead, right) < SAME) {
    ahead = mid + long * (0.7 - 0.55 * Math.floor(nth / 2));
    right = wide * (nth % 2 ? 0.8 : -0.8);
  }
  ahead = Math.max(mid - long, Math.min(mid + long, ahead));
  right = Math.max(-wide, Math.min(wide, right));
  const high = max[2] - min[2];
  const floor = min[2] + high * FLOOR;
  // A height of their own is the seat's; never through the floor or the roof.
  up = Number.isFinite(up) && Math.abs(up) >= SAME ? Math.max(min[2] + high * 0.1, Math.min(min[2] + high * 0.6, up)) : floor;
  out[0] = v.o[0] + (ahead * v.f[0] + right * v.r[0]) * scale;
  out[1] = v.o[1] + up * scale;
  out[2] = v.o[2] + (ahead * v.f[2] + right * v.r[2]) * scale;
  return out;
}
