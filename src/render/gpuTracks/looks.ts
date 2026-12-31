/**
 * What a tracked thing is drawn as from when on, for the units the graphics card places. A player is on foot, then the
 * helicopter they fly (Squad logs a vehicle on the rows of who drives it), then on foot again, then another tank: the
 * place pass drew them as what their first row says for the whole match, and a vehicle nobody saw was the thing a
 * player missed most (2026-12-31). The figures of a small match are their row's; here each key's, by the same columns.
 *
 * A track's own words are the person's look where it is ever one: their keys' words (`people.ts`) are for their
 * legs. The other figures it has have sixteen words of their own each behind the table, placed as a track's are
 * (`TrackFigures.place`), and its head says when which holds (`moreWords.ts`). One person's clothes or gun changing is
 * no change here: a person is drawn as one figure.
 */

import type { SliceJob } from '../../data/slices';
import { TRACK_U32 } from './moreWords';

/** What a store's tracks are drawn as besides their own words. */
export interface StoreLooks {
  /** Per track, the row its own words are for; -1: its first key's. */
  baseRow: Int32Array;
  /** Per look with words of its own: its track, the row it is for and where in the table its words are. */
  track: Int32Array;
  row: Int32Array;
  words: Uint32Array;
  /** Per change, a track's in order, tracks in order: its track, the key it holds from and the look (-1: the track's own words). */
  changeTrack: Int32Array;
  changeKey: Int32Array;
  changeLook: Int32Array;
}

/** Most figures one track has besides its own, and most changes between them: more are recordings that flicker, not players. */
const MOST_LOOKS = 64;
const MOST_CHANGES = 4096;

/** How the looks of the rows are read: `same`: whether two rows name the same thing; `kind`: its figure (null: none known); `person`: whether that is somebody on foot. */
export interface LookRows {
  same: (a: number, b: number) => boolean;
  kind: (row: number) => string | null;
  person: (kind: string) => boolean;
}

/** The looks of tracks added one by one, before the table is laid out. */
export class LooksBuilder {
  private readonly track: number[] = [];
  private readonly row: number[] = [];
  private readonly changeTrack: number[] = [];
  private readonly changeKey: number[] = [];
  private readonly changeLook: number[] = [];
  private readonly base = new Map<number, number>();

  constructor(private readonly rows: LookRows) {}

  /**
   * Track `i`, whose keys `first` to `end` were made from the rows `keyRow`. Returns the row its own words are for, -1
   * for its first key's.
   */
  *add(i: number, first: number, end: number, keyRow: ArrayLike<number>): SliceJob<number> {
    const { same, kind, person } = this.rows;
    // Runs of keys of one thing first: nearly every track is one.
    const from: number[] = [];
    const kinds: string[] = [];
    let last = -1;
    let since = 0;
    for (let k = first; k < end; k++) {
      if ((++since & 0x3fff) === 0) yield;
      const r = keyRow[k];
      if (last >= 0 && (r === last || same(r, last))) continue;
      last = r;
      const c = kind(r);
      // A row that names nothing: what it was goes on.
      if (!c || c === kinds[kinds.length - 1]) continue;
      if (kinds.length && person(c) && person(kinds[kinds.length - 1])) continue;
      if (from.length >= MOST_CHANGES) break;
      from.push(k);
      kinds.push(c);
    }
    if (kinds.length < 2) return -1;
    const own = Math.max(0, kinds.findIndex(person));
    const looks = new Map<string, number>([[kinds[own], -1]]);
    const c0 = this.changeTrack.length;
    for (let n = 0; n < kinds.length; n++) {
      const c = person(kinds[n]) ? kinds[own] : kinds[n];
      let l = looks.get(c);
      if (l === undefined) {
        if (looks.size > MOST_LOOKS) continue;
        looks.set(c, (l = this.track.length));
        this.track.push(i);
        this.row.push(keyRow[from[n]]);
      }
      const at = this.changeTrack.length - 1;
      if (at >= c0 && this.changeLook[at] === l) continue;
      this.changeTrack.push(i);
      this.changeKey.push(from[n]);
      this.changeLook.push(l);
    }
    if (own === 0) return -1;
    this.base.set(i, keyRow[from[own]]);
    return keyRow[from[own]];
  }

  /** Words the looks take in the table. */
  get size(): number {
    return this.track.length * TRACK_U32;
  }

  /** The looks of `tracks` tracks, their words from `at` in the table on; null where every track is one thing. */
  done(tracks: number, at: number): StoreLooks | null {
    if (!this.changeTrack.length) return null;
    const baseRow = new Int32Array(tracks).fill(-1);
    for (const [i, r] of this.base) baseRow[i] = r;
    return {
      baseRow,
      track: Int32Array.from(this.track),
      row: Int32Array.from(this.row),
      words: Uint32Array.from(this.track, (_, n) => at + n * TRACK_U32),
      changeTrack: Int32Array.from(this.changeTrack),
      changeKey: Int32Array.from(this.changeKey),
      changeLook: Int32Array.from(this.changeLook),
    };
  }
}

/** Every stretch of keys of a store's tracks with other looks: the track, the look (-1: its own words) and the keys `from` up to `to`. */
export function eachStretch(l: StoreLooks, trackData: Uint32Array, f: (track: number, look: number, from: number, to: number) => void): void {
  const n = l.changeTrack.length;
  for (let c = 0; c < n; c++) {
    const i = l.changeTrack[c];
    const o = i * TRACK_U32;
    const end = trackData[o] + trackData[o + 1];
    const starts = c === 0 || l.changeTrack[c - 1] !== i;
    f(i, l.changeLook[c], starts ? trackData[o] : l.changeKey[c], c + 1 < n && l.changeTrack[c + 1] === i ? l.changeKey[c + 1] : end);
  }
}
