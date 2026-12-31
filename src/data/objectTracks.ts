/**
 * Things a person sends out, as tracks of their own. A table can log a
 * player's drones and placed gadgets under the player's own name, told apart
 * only by a `pawn` column (operator, drone, gadget) and the object's id
 * (`entity`) - the Rainbow Six Siege reader does. Read as one track, the
 * player would jump between their body and their drone every tick, and a
 * gadget's few rows would pull them across the level.
 *
 * So at load each such object gets a track of its own, named after its
 * owner, what it is and which of the owner's it is: "Ash · drone 2". The
 * player keeps the rows of their body.
 */

import type { Dictionary } from './growable';

/** Pawns that are something a player sent out or put down, not the player (as `figures/tactical.ts` has it). */
const OBJECT = /^(drone|gadget)$/i;

/**
 * Moves the rows of every object (`pawn` drone or gadget) onto a track of its
 * own: `personIds` is rewritten in place, new names interned into `persons`.
 * Objects are numbered per owner and kind in the order they first appear.
 * Returns how many tracks were made.
 */
export function splitObjectTracks(personIds: Uint32Array, persons: Dictionary, pawnIds: Uint32Array, pawnLabels: readonly string[], entity: Float64Array): number {
  const isObject = pawnLabels.map((l) => OBJECT.test(l.trim()));
  if (!isObject.some(Boolean)) return 0;
  const kind = pawnLabels.map((l) => l.trim().toLowerCase());
  // Owner and kind -> objects seen, and each object's track.
  const counts = new Map<string, number>();
  const tracks = new Map<string, number>();
  const n = personIds.length;
  for (let r = 0; r < n; r++) {
    const pw = pawnIds[r];
    if (!isObject[pw]) continue;
    const e = entity[r];
    if (!Number.isFinite(e)) continue;
    const owner = personIds[r];
    const key = `${owner}\u0001${pw}\u0001${e}`;
    let id = tracks.get(key);
    if (id === undefined) {
      const ok = `${owner}\u0001${pw}`;
      const k = (counts.get(ok) ?? 0) + 1;
      counts.set(ok, k);
      const name = persons.labels[owner] ?? '';
      id = persons.intern(`${name ? `${name} · ` : ''}${kind[pw]} ${k}`);
      tracks.set(key, id);
    }
    personIds[r] = id;
  }
  return tracks.size;
}

/**
 * A player with two bodies at once - a Siege operator who drives two shells (Skopos) - logs both under the
 * player's name, told apart only by `entity`. Read as one track the player is in two places in the same instant,
 * so the whole player was played back as single samples, without a trail. A body whose time span overlaps one
 * of the same player's with more rows gets a track of its own: "Name · body 2". Bodies one after another (a
 * new one each round) stay the player's, and so do the bodies of other matches (`sessionIds`) of a table.
 * Returns how many tracks were made.
 */
export function splitSecondBodies(personIds: Uint32Array, persons: Dictionary, pawnIds: Uint32Array, pawnLabels: readonly string[], entity: Float64Array, time: Float64Array | Float32Array, sessionIds: Uint32Array | null = null): number {
  const isObject = pawnLabels.map((l) => OBJECT.test(l.trim()));
  // Each body's rows, first and last time, by owner and match.
  const bodies = new Map<string, Map<number, { rows: number; first: number; last: number }>>();
  const n = personIds.length;
  for (let r = 0; r < n; r++) {
    if (isObject[pawnIds[r]]) continue;
    const e = entity[r];
    const t = time[r];
    if (!Number.isFinite(e) || !Number.isFinite(t)) continue;
    const key = sessionIds ? `${personIds[r]}\u0001${sessionIds[r]}` : `${personIds[r]}`;
    let of = bodies.get(key);
    if (!of) bodies.set(key, (of = new Map()));
    const b = of.get(e);
    if (!b) of.set(e, { rows: 1, first: t, last: t });
    else {
      b.rows++;
      if (t < b.first) b.first = t;
      if (t > b.last) b.last = t;
    }
  }
  // Owner, match and body -> the body's own track. A game numbers its bodies anew: the same number is another body there.
  const moved = new Map<string, number>();
  for (const [key, of] of bodies) {
    if (of.size < 2) continue;
    const owner = Number(key.split('\u0001')[0]);
    const list = [...of.entries()].sort((a, b) => b[1].rows - a[1].rows);
    let k = 1;
    for (let i = 1; i < list.length; i++) {
      const [e, b] = list[i];
      const overlaps = list.some(([, o], j) => j < i && b.first < o.last && o.first < b.last);
      if (!overlaps) continue;
      const name = persons.labels[owner] ?? '';
      moved.set(`${key}\u0001${e}`, persons.intern(`${name ? `${name} · ` : ''}body ${++k}`));
    }
  }
  if (!moved.size) return 0;
  for (let r = 0; r < n; r++) {
    if (isObject[pawnIds[r]]) continue;
    const id = moved.get(`${sessionIds ? `${personIds[r]}\u0001${sessionIds[r]}` : personIds[r]}\u0001${entity[r]}`);
    if (id !== undefined) personIds[r] = id;
  }
  return moved.size;
}

/** Metres the level's extent (from the bodies) is widened by around and up and down, as the Siege reader does. */
export const JUNK_MARGIN_XZ = 25;
export const JUNK_MARGIN_UP = 12;
/** Fewer body rows than this give no extent: only the values and the tracks are checked then. */
const EXTENT_MIN_ROWS = 200;
/** A coordinate closer to zero than this (and not zero) is no coordinate: an id's bytes read as a float (8.6e-41). */
const DENORMAL = 1e-30;
/** Within this many metres of the origin a row is the size of a rotation or an offset, not a place... */
const NEAR_ORIGIN_M = 1.5;
/** ...where the bodies never come within this many metres of it. */
const BODIES_AWAY_M = 5;
/** Metres a second a drone and a gadget can move (driven or thrown); faster than that to somewhere and back is a spike. */
const SPEED: Record<string, number> = { drone: 25, gadget: 40 };
/** A step shorter than this is never a jump. */
const JUMP_MIN_M = 2;
/** At most this many rows away before the track is back where it could have got from where it left. */
const SPIKE_MAX = 12;

export interface ObjectJunkInput {
  personIds: Uint32Array;
  pawnIds: Uint32Array;
  pawnLabels: readonly string[];
  sessionIds: Uint32Array | null;
  /** Seconds. */
  time: Float64Array | null;
  /** World positions (y up). */
  px: Float32Array;
  py: Float32Array;
  pz: Float32Array;
  /** World units a metre. */
  units: number;
}

/**
 * Rows of a person's things that are no places, set to NaN so the load drops them: files the Rainbow Six Siege
 * reader wrote before 0.10 read some packets' other numbers as positions - an id as (8.6e-41, 0, 0), a rotation as
 * (0.5, -0.5, -0.5) - and a placed gadget flew to the level's corner and back, a drone slid across the map.
 *
 * A body's, drone's or gadget's row goes where a coordinate is a denormal, or where it lies within a metre or two of
 * the origin while the bodies of its match never come near there. A drone's or gadget's row also goes where it lies
 * outside the bodies' extent (widened by `JUNK_MARGIN_XZ`, `JUNK_MARGIN_UP`), and where its track leaves faster than
 * the thing moves and comes back within a few rows (a spike). A jump that stays (a gadget picked up and put down
 * elsewhere) is kept: the tracks' gaps (`gaps.ts`) show it as a jump. Returns how many rows were dropped.
 */
export function dropObjectJunk(o: ObjectJunkInput): number {
  const { personIds, pawnIds, pawnLabels, sessionIds, time, px, py, pz } = o;
  const units = o.units > 0 ? o.units : 1;
  const kind = pawnLabels.map((l) => l.trim().toLowerCase());
  const isObject = kind.map((k) => OBJECT.test(k));
  const isBody = kind.map((k) => k === 'operator');
  const n = personIds.length;
  const session = (r: number) => (sessionIds ? sessionIds[r] : 0);
  let dropped = 0;
  const drop = (r: number) => {
    if (Number.isNaN(px[r])) return;
    px[r] = NaN;
    py[r] = NaN;
    pz[r] = NaN;
    dropped++;
  };
  const tiny = (v: number) => v !== 0 && Math.abs(v) < DENORMAL;

  // Each match's bodies: their extent and how near the origin they come.
  const bodyRows = new Map<number, number[]>();
  for (let r = 0; r < n; r++) {
    if (!isBody[pawnIds[r]]) continue;
    const x = px[r], y = py[r], z = pz[r];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || tiny(x) || tiny(y) || tiny(z)) continue;
    const s = session(r);
    const list = bodyRows.get(s);
    if (list) list.push(r);
    else bodyRows.set(s, [r]);
  }
  interface Bounds { lo: [number, number, number]; hi: [number, number, number]; near: number }
  const bounds = new Map<number, Bounds>();
  for (const [s, rows] of bodyRows) {
    const pct = (col: Float32Array, p: number) => {
      const v = Float32Array.from(rows, (r) => col[r]).sort();
      return v[Math.min(v.length - 1, Math.max(0, Math.round(p * (v.length - 1))))];
    };
    // How near the origin the bodies come, their own rows near it left out (those are the same junk).
    let near = Infinity;
    for (const r of rows) {
      const d = Math.hypot(px[r], py[r], pz[r]);
      if (d >= NEAR_ORIGIN_M * units && d < near) near = d;
    }
    const mx = JUNK_MARGIN_XZ * units, my = JUNK_MARGIN_UP * units;
    bounds.set(s, rows.length >= EXTENT_MIN_ROWS
      ? { lo: [pct(px, 0.001) - mx, pct(py, 0.001) - my, pct(pz, 0.001) - mx], hi: [pct(px, 0.999) + mx, pct(py, 0.999) + my, pct(pz, 0.999) + mx], near }
      : { lo: [-Infinity, -Infinity, -Infinity], hi: [Infinity, Infinity, Infinity], near });
  }

  // Values that are no coordinates, and things outside the level.
  const tracks = new Map<number, number[]>();
  for (let r = 0; r < n; r++) {
    const pw = pawnIds[r];
    if (!isBody[pw] && !isObject[pw]) continue;
    const x = px[r], y = py[r], z = pz[r];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    const b = bounds.get(session(r));
    if (tiny(x) || tiny(y) || tiny(z) || (b && Math.hypot(x, y, z) < NEAR_ORIGIN_M * units && b.near > BODIES_AWAY_M * units)) {
      drop(r);
      continue;
    }
    if (!isObject[pw]) continue;
    if (b && (x < b.lo[0] || y < b.lo[1] || z < b.lo[2] || x > b.hi[0] || y > b.hi[1] || z > b.hi[2])) {
      drop(r);
      continue;
    }
    const key = personIds[r] * 65536 + session(r);
    const list = tracks.get(key);
    if (list) list.push(r);
    else tracks.set(key, [r]);
  }

  // Spikes on each thing's own track.
  if (time) {
    for (const rows of tracks.values()) {
      if (rows.length < 2) continue;
      rows.sort((a, b) => time[a] - time[b]);
      const speed = (SPEED[kind[pawnIds[rows[0]]]] ?? 40) * units;
      const fast = (a: number, b: number) => {
        const d = Math.hypot(px[b] - px[a], py[b] - py[a], pz[b] - pz[a]);
        if (d <= JUMP_MIN_M * units) return false;
        const dt = Math.abs(time[b] - time[a]);
        return dt <= 0 || d / dt > speed;
      };
      let home = rows[0];
      let i = 1;
      while (i < rows.length) {
        const r = rows[i];
        if (fast(home, r)) {
          let back = -1;
          for (let j = i + 1; j < Math.min(rows.length, i + 1 + SPIKE_MAX); j++) {
            if (!fast(home, rows[j])) {
              back = j;
              break;
            }
          }
          if (back >= 0) {
            for (let j = i; j < back; j++) drop(rows[j]);
            i = back;
            continue;
          }
          // A stray first row: the track leaves it too fast and goes on from where it lands.
          if (home === rows[0] && i + 1 < rows.length && !fast(r, rows[i + 1])) drop(home);
        }
        home = r;
        i++;
      }
    }
  }
  return dropped;
}
