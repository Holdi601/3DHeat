/**
 * What the units of an overlay are and whom they carry, by time: pass 1 of each job (`scan.ts`) finds where a unit's
 * rows start to say another figure and who sits in what; here a unit's jobs are put one after another. The overlay's
 * standing-in rows then say every figure (`assemble.ts`), and the riders are read by the code that reads them of a
 * match loaded in full (`leanRiders`), so both draw the same people in the same seats.
 */

import { Dictionary } from '../../data/growable';
import { ridersSteps, type Riders } from '../../data/riders';
import type { SliceJob } from '../../data/slices';
import type { AttributeColumn, Dataset } from '../../state/types';
import type { LeanBuilt } from './assemble';
import { BOX, type LeanSpec, type Pass1Result } from './scan';

/** Most changes of one unit: more are a column that flickers. */
const MOST = 4096;

/** The rows that say who sits in what, for `leanRiders`: a few a ride. */
export interface LeanRides {
  count: number;
  /** The track, its match and the overlay second. */
  track: Uint32Array;
  group: Uint32Array;
  time: Float64Array;
  columns: { as: string; ids: Uint32Array; labels: string[] }[];
}

/** What is known of a unit before its changes. */
export interface UnitBase {
  /** The first job with an own row of unit `g`. */
  firstJob: (g: number) => number;
  /** Its value of meta column `m` there. */
  meta: (m: number, g: number) => string;
}

interface Change {
  /** Seconds, as in the file. */
  t: number;
  values: string[];
}

export class UnitsOverTime {
  /** The meta columns that name the figure, by their places in the spec's. */
  readonly kinds: number[];
  private readonly byName: boolean;
  private readonly waiting = new Map<number, { ids: Int32Array; r: Pick<Pass1Result, 'samples' | 'box' | 'meta' | 'changes' | 'said'> }>();
  private next = 0;
  private readonly changes = new Map<number, Change[]>();
  private readonly sUnit: number[] = [];
  private readonly sT: number[] = [];
  private readonly sIds: number[][];
  private readonly sDict: Dictionary[];
  /** What a unit's rows said last: where the row is, and whether it is the second that says so. */
  private readonly last = new Map<number, { key: string; at: number; twice: boolean }>();

  constructor(
    private readonly spec: LeanSpec,
    private readonly base: UnitBase,
  ) {
    this.kinds = (spec.kinds ?? []).map((c) => spec.meta.indexOf(c));
    this.byName = !!spec.rides?.some((c) => c.as === 'RidingUnit');
    this.sIds = (spec.rides ?? []).map(() => []);
    this.sDict = (spec.rides ?? []).map(() => new Dictionary());
  }

  /** Job `j` is through pass 1, its local units the units `ids`: jobs come in any order, a unit's are taken in theirs. */
  add(j: number, ids: Int32Array, r: Pass1Result): void {
    if (!this.kinds.length && !r.said) return;
    this.waiting.set(j, { ids, r: { samples: r.samples, box: r.box, meta: r.meta, changes: r.changes, said: r.said } });
    for (let w = this.waiting.get(this.next); w; w = this.waiting.get(this.next)) {
      this.waiting.delete(this.next);
      this.take(this.next++, w.ids, w.r);
    }
  }

  private take(j: number, ids: Int32Array, r: Pick<Pass1Result, 'samples' | 'box' | 'meta' | 'changes' | 'said'>): void {
    for (let u = 0; u < ids.length; u++) {
      const g = ids[u];
      if (!r.samples[u] || this.base.firstJob(g) === j) continue;
      const now = this.changes.get(g)?.at(-1)?.values;
      if (this.kinds.some((m, c) => r.meta[m][u] !== (now ? now[c] : this.base.meta(m, g)))) this.change(g, r.box[u * BOX + 6], this.kinds.map((m) => r.meta[m][u]));
    }
    const c = r.changes;
    for (let n = 0; n < c.count; n++) this.change(ids[c.unit[n]], c.t[n], c.values.map((v) => v[n]));
    if (r.said) this.say(ids, r.said);
  }

  private change(g: number, t: number, values: string[]): void {
    const l = this.changes.get(g);
    if (!l) this.changes.set(g, [{ t, values }]);
    else if (l.length < MOST) l.push({ t, values });
  }

  private say(ids: Int32Array, s: NonNullable<Pass1Result['said']>): void {
    for (let n = 0; n < s.count; n++) {
      const g = ids[s.unit[n]];
      const key = s.values.map((v) => v[n]).join('\u0000');
      const had = this.last.get(g);
      // On foot, or a vehicle: nothing to say until it is another.
      const nothing = this.byName && s.values[0][n] === '';
      if (had?.key === key) {
        if (nothing) continue;
        if (had.twice) {
          this.sT[had.at] = Math.max(this.sT[had.at], s.t[n]);
          continue;
        }
      } else if (!had && nothing) {
        this.last.set(g, { key, at: -1, twice: false });
        continue;
      }
      this.last.set(g, { key, at: this.sT.length, twice: had?.key === key });
      this.sUnit.push(g);
      this.sT.push(s.t[n]);
      s.values.forEach((v, c) => this.sIds[c].push(this.sDict[c].intern(v[n])));
    }
  }

  /** When unit `g` becomes something else, in time order. */
  of(g: number): readonly Change[] {
    return this.changes.get(g) ?? [];
  }

  /** The value of meta column `m` of unit `g` at `t` (file seconds). */
  at(g: number, m: number, t: number): string {
    const c = this.kinds.indexOf(m);
    let out = this.base.meta(m, g);
    if (c >= 0)
      for (const x of this.of(g)) {
        if (x.t > t) break;
        out = x.values[c];
      }
    return out;
  }

  /** The rows of who sits in what, of the units that are tracks; null: nobody sits in anything. */
  rides(trackOf: Int32Array, groupOf: Uint32Array, seconds: (group: number, t: number) => number): LeanRides | null {
    const rows: number[] = [];
    for (let n = 0; n < this.sUnit.length; n++) if (trackOf[this.sUnit[n]] >= 0) rows.push(n);
    if (!rows.length) return null;
    return {
      count: rows.length,
      track: Uint32Array.from(rows, (n) => trackOf[this.sUnit[n]]),
      group: Uint32Array.from(rows, (n) => groupOf[this.sUnit[n]]),
      time: Float64Array.from(rows, (n) => seconds(groupOf[this.sUnit[n]], this.sT[n])),
      columns: this.spec.rides!.map((c, k) => ({ as: c.as, ids: Uint32Array.from(rows, (n) => this.sIds[k][n]), labels: this.sDict[k].labels })),
    };
  }
}

const known = new WeakMap<LeanRides, Riders | null>();

/** Who rides in what in an overlay, its tracks the persons. */
export function* leanRiders(b: LeanBuilt): SliceJob<Riders | null> {
  const s = b.rides;
  if (!s) return null;
  const had = known.get(s);
  if (had !== undefined) return had;
  // A name stands for a unit of its own match only.
  const own = (group: number, name: string) => `${group}\u0001${name}`;
  const attrs = s.columns.map(({ as, ids, labels }): Partial<AttributeColumn> => {
    if (/^(entity|vehicleId)$/.test(as)) return { name: as, kind: 'number', data: Float64Array.from(ids, (i) => (labels[i] ? Number(labels[i]) : NaN)) as unknown as AttributeColumn['data'] };
    if (as !== 'RidingUnit') return { name: as, kind: 'category', data: ids, categories: labels };
    const names = new Dictionary();
    return { name: as, kind: 'category', data: Uint32Array.from(ids, (i, n) => names.intern(labels[i] ? own(s.group[n], labels[i]) : '')), categories: names.labels };
  });
  const rows = {
    count: s.count,
    time: s.time,
    timeSorted: false,
    personId: s.track,
    personLabels: b.trackKey.map((k, i) => own(b.trackGroup[i], k)),
    sessionId: s.group,
    sessionLabels: b.groups,
    attrs,
  } as unknown as Dataset;
  const out = yield* ridersSteps(rows);
  known.set(s, out);
  return out;
}

/** Whether the person of track `i` looks out of the hatch at `t`; null: nobody ever does. */
export function leanLooksOut(b: LeanBuilt): ((track: number, t: number) => boolean) | null {
  const c = b.rides?.columns.find((x) => x.as === 'states');
  const yes = c ? c.labels.indexOf('turnedOut') : -1;
  if (!c || yes < 0) return null;
  const { count, track, time } = b.rides!;
  const of = new Map<number, number[]>();
  for (let n = 0; n < count; n++) {
    const l = of.get(track[n]);
    if (l) l.push(n);
    else of.set(track[n], [n]);
  }
  for (const l of of.values()) l.sort((x, y) => time[x] - time[y]);
  return (i, t) => {
    let out = false;
    for (const n of of.get(i) ?? []) {
      if (time[n] > t) break;
      out = c.ids[n] === yes;
    }
    return out;
  };
}
