/**
 * How many planes a squadron has at a moment: the count its first row gives
 * (`unit_start` with `value` planes, World of Warships), less the planes its
 * `plane_lost` rows say were shot down (`value` each) up to then. Worked out
 * once a dataset, per person (a squadron is a track of its own since the load:
 * `unitTracks.ts`) and match: "Name · plane 1" is another squadron in each of
 * its owner's battles loaded together.
 */

import type { Dataset } from '../state/types';
import { rowReader } from './packed';
import { ANY_MATCH, matchIdsOf, whoseRows } from './matchRows';

interface Squadron {
  start: number;
  /** When planes were lost, in time order, and how many each time. */
  at: number[];
  lost: number[];
}

const cache = new WeakMap<Dataset, Map<number, Squadron> | null>();

/** Event labels of a squadron's start and of planes lost. */
const START = /^unit_start$/i;
const LOST = /^plane_lost$/i;

function squadronsOf(d: Dataset): Map<number, Squadron> | null {
  if (cache.has(d)) return cache.get(d)!;
  const ev = d.attrs.find((a) => a.kind === 'category' && a.categories && /^events?$/i.test(a.name.trim()));
  const kind = d.attrs.find((a) => a.kind === 'category' && a.categories && /^unit.?kind$/i.test(a.name.trim()));
  const value = d.attrs.find((a) => a.kind === 'number' && /^value$/i.test(a.name.trim()));
  let out: Map<number, Squadron> | null = null;
  if (ev && kind && value && d.personId && d.time) {
    const start = ev.categories!.map((c) => START.test(c.trim()));
    const lost = ev.categories!.map((c) => LOST.test(c.trim()));
    const air = kind.categories!.map((c) => /^aircraft$/i.test(c.trim()));
    const ids = rowReader(ev);
    const kinds = rowReader(kind);
    const v = rowReader(value);
    out = new Map();
    const whose = whoseRows(d).at;
    for (let r = 0; r < d.count; r++) {
      const e = ids(r);
      if ((!start[e] && !lost[e]) || !air[kinds(r)]) continue;
      const p = whose(r);
      let s = out.get(p);
      if (!s) out.set(p, (s = { start: NaN, at: [], lost: [] }));
      const n = v(r);
      if (!Number.isFinite(n)) continue;
      if (start[e]) {
        if (!Number.isFinite(s.start)) s.start = n;
      } else {
        s.at.push(d.time[r]);
        s.lost.push(n);
      }
    }
    for (const [p, s] of out) {
      if (!Number.isFinite(s.start)) {
        out.delete(p);
        continue;
      }
      const order = s.at.map((_, i) => i).sort((a, b) => s.at[a] - s.at[b]);
      s.at = order.map((i) => s.at[i]);
      s.lost = order.map((i) => s.lost[i]);
    }
    if (!out.size) out = null;
  }
  cache.set(d, out);
  return out;
}

/** A person's squadron in a match; with no match said, that of the first they have one in. */
function squadronOf(d: Dataset, person: number, match: number): Squadron | undefined {
  const all = squadronsOf(d);
  const n = matchIdsOf(d).count;
  if (!all || !n) return all?.get(person);
  const persons = Math.max(1, d.personLabels.length);
  if (match !== ANY_MATCH) return all.get(person + persons * match);
  for (let m = 0; m < n; m++) {
    const s = all.get(person + persons * m);
    if (s) return s;
  }
  return undefined;
}

/**
 * When each plane of a squadron is lost, the wingman flying last first: `[k]` the time from which plane `k`
 * (0: the leader) is gone, Infinity for one that is not shot down. Null as `planesAt`.
 */
export function planeEnds(d: Dataset, person: number, match = ANY_MATCH): Float64Array | null {
  const s = squadronOf(d, person, match);
  if (!s) return null;
  const n = Math.max(0, Math.round(s.start));
  const out = new Float64Array(n).fill(Infinity);
  let left = s.start;
  for (let i = 0; i < s.at.length; i++) {
    left -= s.lost[i];
    for (let k = Math.max(0, Math.ceil(left)); k < n && out[k] === Infinity; k++) out[k] = s.at[i];
  }
  return out;
}

/** A squadron's planes at time `t` (never below 0); null for a person that is no squadron or whose count the data does not give. */
export function planesAt(d: Dataset, person: number, t: number, match = ANY_MATCH): number | null {
  const s = squadronOf(d, person, match);
  if (!s) return null;
  let n = s.start;
  for (let i = 0; i < s.at.length && s.at[i] <= t; i++) n -= s.lost[i];
  return Math.max(0, n);
}
