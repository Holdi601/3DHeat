/**
 * The GPU tracks' keys built by the native core over every row it holds
 * (`native/crates/core/src/tracks.rs`), for a load the page holds every
 * `pageStep`-th row of: the page's own store (`store.ts`) is built from its
 * copy as always (the CPU's picks, labels and cards read it), the viewport
 * draws the core's keys. What the core is asked, what it answers, and the
 * track table that goes with its keys: the page's (kinds, meshes, colours,
 * symbol class), with each track's key range, chunk spans, span and gap flag
 * the core's, and its hold and dead span worked out again over the core's
 * first and last key. A person the core has keys for and the page no row of
 * (thinned by row, a short-lived unit can lose every row) gets a track after
 * the page's: a far-off dart in its team's colour, as a track of no known kind.
 */

import { unitsPerMetreOf } from '../../data/worldUnits';
import type { Dataset } from '../../state/types';
import { positionRows } from '../../figures/motion';
import { endsOf, holdAfterKeys } from '../../data/despawn';
import { deathsOf, lastDeadSpan, packDeadSpan } from '../../data/deaths';
import { FLAG_AIM, FLAG_GAPS, FLAG_PERSON, HOLD_ON, setDeadSpan, TRACK_U32, TrackFigures, type GpuTrackStore } from './store';
import { aimRequest } from '../../figures/aim';
import { gearColumnNames } from '../../figures/gearstate';
import { Domain } from '../../figures/symbolClass';
import { postureRequest } from '../../figures/personMotion';
import { trackLeg } from './store';
import { HEAD_U32, headOf, LOOK_U32, pointerWords } from './moreWords';

/** Words a person's entry takes in the core's answer: first key, count, chunk (u32), span (6 x f32), t0, t1 (f32), flags. */
export const PERSON_U32 = 12;
/** Words before the entries: keys, chunk u32, persons, tolerance (f32), samples, build ms (f32), aim keys (1: there). */
export const CORE_HEAD_U32 = 7;
const PERSON_GAPS = 1;

/** What the core builds the keys with (`tracks::TrackRequest`). */
export interface CoreTracksRequest {
  maxKeys: number;
  units: number;
  persons: number;
  events: string | null;
  own: number[];
  roll: string | null;
  aim?: ReturnType<typeof aimRequest>;
  gear?: { gear: string | null; agl: string | null; flying: number[] };
  /** Which persons are people with joints (their legs, metres; 0 for the rest), where their stride starts, and the posture columns. */
  people?: { legs: number[]; seeds: number[] } & ReturnType<typeof postureRequest>;
}

export interface CoreKeys {
  keys: number;
  chunkU32: number;
  tolerance: number;
  samples: number;
  buildMs: number;
  /** Aim keys follow the chunk spans (the tracks carry `FLAG_AIM`). */
  aim: boolean;
  /** `PERSON_U32` a person. */
  persons: Uint32Array;
  /** Tracks in the table made for them (`coreTrackTable`): the page's, and those it has no row of. */
  tracks?: number;
}

/** The request for dataset `d`: its units, events column (own positions only) and roll column, as `buildSteps` reads them. */
export function coreTracksRequest(d: Dataset, maxKeys: number, s?: GpuTrackStore): CoreTracksRequest {
  const ev = d.attrs.find((a) => a.kind === 'category' && a.categories && /^events?$/i.test(a.name.trim()));
  const { own } = positionRows(d);
  const roll = d.attrs.find((a) => a.kind !== 'category' && /^roll$/i.test(a.name.trim()));
  return {
    maxKeys,
    units: unitsPerMetreOf(d),
    persons: Math.max(1, d.personLabels.length),
    events: ev && own ? ev.name : null,
    own: own ? Array.from(own) : [],
    roll: roll ? roll.name : null,
    ...coreAimRequest(d, s),
  };
}

/** The turret, gun and landing gear part of the request: the columns' names and the page's own decisions. */
function coreAimRequest(d: Dataset, s?: GpuTrackStore): Pick<CoreTracksRequest, 'aim' | 'gear' | 'people'> {
  const out: Pick<CoreTracksRequest, 'aim' | 'gear' | 'people'> = {};
  const aim = aimRequest(d);
  if (aim) out.aim = aim;
  const g = gearColumnNames(d);
  if (g && s) {
    // Which persons fly, by what their track is drawn as (`aimKeys`: aircraft and helicopters).
    const flying = new Array<number>(Math.max(1, d.personLabels.length)).fill(0);
    for (let i = 0; i < s.tracks; i++) {
      const dom = (s.trackData[i * TRACK_U32 + 15] >>> 16) & 15;
      if (dom === Domain.Air) flying[s.personOf[i]] = 1;
      else if (dom === Domain.Heli) flying[s.personOf[i]] = 2;
    }
    // One whose other tank or plane flies (`looks.ts`); a player on foot at times has a person's words at every key.
    for (let n = 0; s.looks && n < s.looks.words.length; n++) {
      const i = s.looks.track[n];
      const dom = (s.trackData[s.looks.words[n] + 15] >>> 16) & 15;
      if (!flying[s.personOf[i]] && (dom === Domain.Air || dom === Domain.Heli) && !(s.trackData[i * TRACK_U32 + 5] & FLAG_PERSON)) flying[s.personOf[i]] = dom === Domain.Air ? 1 : 2;
    }
    if (flying.some((v) => v)) out.gear = { ...g, flying };
  }
  // The people among the tracks: their keys' words are the core's too (`people.rs`).
  if (s) {
    const n = Math.max(1, d.personLabels.length);
    const legs = new Array<number>(n).fill(0);
    const seeds = new Array<number>(n).fill(0);
    for (let i = 0; i < s.tracks; i++) {
      if (!(s.trackData[i * TRACK_U32 + 5] & FLAG_PERSON)) continue;
      legs[s.personOf[i]] = trackLeg(s.trackData, i * TRACK_U32, s.meshes);
      seeds[s.personOf[i]] = i;
    }
    if (legs.some((v) => v)) out.people = { legs, seeds, ...postureRequest(d) };
  }
  return out;
}

/** The core's answer (`viewport_core_tracks`): its counts, then an entry a person. */
export function parseCoreKeys(buf: ArrayBuffer): CoreKeys {
  const u = new Uint32Array(buf);
  const f = new Float32Array(buf);
  const n = u[2];
  return { keys: u[0], chunkU32: u[1], tolerance: f[3], samples: u[4], buildMs: f[5], aim: u[6] === 1, persons: u.subarray(CORE_HEAD_U32, CORE_HEAD_U32 + n * PERSON_U32) };
}

/** The tracks drawn from the core's keys: the table, how many, and per mesh how many may draw with it. */
export interface CoreTable {
  table: Uint32Array;
  tracks: number;
  meshTracks: Uint32Array;
  /** Tracks of persons the page has no row of (after the page's). */
  extra: number;
}

/** The page's words from `from` on into `out` at `to`, for `tracks` tracks, everything in them that names a place in the table moved along. */
function moved(s: GpuTrackStore, from: number, out: Uint32Array, tracks: number, to: number): void {
  const by = to - from;
  out.set(s.trackData.subarray(from), to);
  for (let i = 0; i < s.tracks; i++) {
    const h = headOf(s.trackData, s.tracks, i);
    if (!h) continue;
    const at = h + by;
    out[tracks * TRACK_U32 + i] = at;
    const looks = out[at];
    out[at + 1] = at + HEAD_U32;
    if (out[at + 2]) out[at + 3] += by;
    for (let n = 0; n < looks; n++) {
      const o = at + HEAD_U32 + n * LOOK_U32 + 1;
      // A look that is the track's own words is where it was: the page's tracks are the first.
      if (out[o] >= from) out[o] += by;
    }
  }
}

/**
 * The track table (the tracks, `TRACK_U32` a track, at least one) for the core's keys: the
 * page's store's with each track's key range, chunk offset (its spans follow the table in the
 * viewport's buffer), span, gap flag, hold and dead span from the core's entry for its person;
 * then a track for each person with keys the page has no track for.
 */
export function coreTrackTable(s: GpuTrackStore, k: CoreKeys): CoreTable {
  const d = s.dataset;
  const e = k.persons;
  const persons = Math.floor(e.length / PERSON_U32);
  const missing: number[] = [];
  // Effect rows under a name of their own are no unit (`despawn.ts`): the page left them out, the core's keys too.
  const ends = endsOf(d);
  for (let p = 0; p < persons; p++) if (e[p * PERSON_U32 + 1] > 0 && !(s.trackOf[p] >= 0) && ends.unit[p] !== 0) missing.push(p);
  const tracks = s.tracks + missing.length;
  // What the tracks are besides (`moreWords.ts`) goes with them: the pointers, and everything after the page's chunks.
  const words = Math.max(1, tracks) * TRACK_U32;
  const from = s.looks ? s.looks.words[0] : s.rides ? s.rides.at : s.trackData.length;
  const more = from < s.trackData.length;
  const to = words + (more ? pointerWords(Math.max(1, tracks)) : 0);
  const head = (to + s.trackData.length - from + 7) & ~7;
  const out = new Uint32Array(head);
  out.set(s.trackData.subarray(0, Math.max(1, s.tracks) * TRACK_U32));
  if (more) moved(s, from, out, tracks, to);
  const f = new Float32Array(out.buffer);
  const ef = new Float32Array(e.buffer, e.byteOffset, e.length);
  const meshTracks = s.meshTracks.slice();
  if (missing.length) {
    const figures = new TrackFigures(d);
    missing.forEach((p, j) => figures.place(out, f, (s.tracks + j) * TRACK_U32, p, -1, !!d.yaw));
    for (let m = 0; m < meshTracks.length; m++) meshTracks[m] += figures.meshTracks[m];
  }
  const deaths = deathsOf(d);
  for (let i = 0; i < tracks; i++) {
    const o = i * TRACK_U32;
    const p = i < s.tracks ? s.personOf[i] : missing[i - s.tracks];
    const q = p * PERSON_U32;
    if (q + PERSON_U32 > e.length || e[q + 1] === 0) {
      // No keys in the core for it: drawn as none.
      out[o + 1] = 0;
      continue;
    }
    out[o] = e[q];
    out[o + 1] = e[q + 1];
    out[o + 7] = head + e[q + 2];
    for (let j = 0; j < 6; j++) out[o + 8 + j] = e[q + 3 + j];
    // A person's words are asked for with the keys (`coreAimRequest`), in place of a turret's.
    const words = !k.aim ? 0 : out[o + 5] & FLAG_PERSON ? FLAG_PERSON : FLAG_AIM;
    out[o + 5] = ((out[o + 5] & ~(FLAG_GAPS | FLAG_AIM | FLAG_PERSON)) | (e[q + 11] & PERSON_GAPS ? FLAG_GAPS : 0) | words) >>> 0;
    const t0 = ef[q + 9];
    const t1 = ef[q + 10];
    const hold = holdAfterKeys(ends, p, t1);
    f[o + 14] = hold === Infinity ? HOLD_ON : hold + 1;
    const span = deaths.any ? lastDeadSpan(deaths, p) : null;
    setDeadSpan(out, o, span ? packDeadSpan(span[0], span[1], t0, t1) : 0);
  }
  for (let n = 0; s.looks && n < s.looks.words.length; n++) {
    const o = s.looks.words[n] - from + to;
    const own = out[s.looks.track[n] * TRACK_U32 + 5];
    out[o + 5] = ((out[o + 5] & ~(FLAG_GAPS | FLAG_AIM)) | (own & (FLAG_GAPS | FLAG_AIM))) >>> 0;
  }
  return { table: out, tracks, meshTracks, extra: missing.length };
}
