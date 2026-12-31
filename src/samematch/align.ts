/**
 * Lines two recordings of one match up in time (docs/same-match.md): from what happened in both (the same kill, the
 * same door, the same line of chat), then finer from where the people both saw were. Each step says how far off it can
 * still be. A clock that runs a little faster than the other (a video's) is measured too.
 */

import { eventKindOf } from '../data/canonical';
import { normName } from './names';
import type { Labels, TableFacts } from './facts';

/** Seconds of the second recording's clock to the first's: `t1 = t2 * rate + offset`. */
export interface TimeFit {
  offset: number;
  rate: number;
}

export interface Alignment extends TimeFit {
  /** How far off the times can still be, seconds. */
  sure: number;
  /** What it rests on. */
  by: 'events' | 'places' | 'clock' | 'hand';
  /** Events of both that agree, and those of both that would have to. */
  events: number;
  of: number;
  /** How far apart the same people are once lined up, table units (median); null where nobody was seen by both. */
  apart: number | null;
  /** People seen by both whose places could be compared. */
  people: number;
}

/** More than this a clock never drifts: 5 s in 1000. */
export const MAX_DRIFT = 0.005;

const SAMPLE = new Set(['', 'position', 'pos', 'sample', 'move', 'vehicle', 'unit', 'drone', 'gadget', 'flight', 'state']);

/** Events that are places over and over, not something that happened. */
export const isSampleEvent = (label: string): boolean => SAMPLE.has(label.trim().toLowerCase());

export function median(a: number[]): number {
  if (!a.length) return NaN;
  const s = [...a].sort((p, q) => p - q);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

interface Anchor {
  t: number;
  key: string;
}

/** What happened rarely enough to be told apart: by kind, who, whom and about what. */
export function anchorsOf(f: TableFacts, named = true, rows?: (r: number) => boolean): Anchor[] {
  if (!f.event) return [];
  const skip = f.event.labels.map(isSampleEvent);
  const norm = (l: Labels | null) => l?.labels.map((x) => normName(x)) ?? null;
  const who = norm(f.person);
  const other = norm(f.other);
  const what = f.what?.labels ?? null;
  const out: Anchor[] = [];
  for (let r = 0; r < f.rows; r++) {
    const e = f.event.ids[r];
    if (skip[e] || !Number.isFinite(f.time[r]) || (rows && !rows(r))) continue;
    const a = named && who ? who[f.person!.ids[r]] : '';
    const b = named && other ? other[f.other!.ids[r]] : '';
    const w = what ? what[f.what!.ids[r]] : '';
    out.push({ t: f.time[r], key: `${f.event.labels[e].toLowerCase()}|${a}|${b}|${w}` });
  }
  return out;
}

/** More of one kind than this in either recording tells no moment from another. */
const RARE = 6;

interface Pair {
  a: number;
  b: number;
  w: number;
}

function pairsOf(a: Anchor[], b: Anchor[]): Pair[] {
  const group = (l: Anchor[]) => {
    const m = new Map<string, number[]>();
    for (const x of l) {
      const g = m.get(x.key);
      if (g) g.push(x.t);
      else m.set(x.key, [x.t]);
    }
    return m;
  };
  const ga = group(a);
  const out: Pair[] = [];
  for (const [k, tb] of group(b)) {
    const ta = ga.get(k);
    if (!ta || ta.length > RARE || tb.length > RARE) continue;
    const w = 1 / (ta.length * tb.length);
    for (const p of ta) for (const q of tb) out.push({ a: p, b: q, w });
  }
  return out;
}

export interface EventFit extends TimeFit {
  sure: number;
  events: number;
  /** Events of both that could have agreed: inside the time both recorded. */
  of: number;
  /** Weight of the second best line-up over the best: near 1, neither is to be trusted. */
  rival: number;
}

/** The time fit most events of both agree on; null where too few do. */
export function fitEvents(a: Anchor[], b: Anchor[], least = 3): EventFit | null {
  const pairs = pairsOf(a, b);
  if (pairs.length < least) return null;
  const d: (Pair & { d: number })[] = pairs.map((p) => ({ ...p, d: p.a - p.b })).sort((p, q) => p.d - q.d);
  // The two seconds of difference that hold the most, a clock's drift over a match included.
  const W = 2;
  let best = 0;
  let from = 0;
  let to = 0;
  let sum = 0;
  let lo = 0;
  const sums: { at: number; w: number }[] = [];
  for (let hi = 0; hi < d.length; hi++) {
    sum += d[hi].w;
    while (d[hi].d - d[lo].d > W) sum -= d[lo++].w;
    sums.push({ at: d[hi].d, w: sum });
    if (sum > best + 1e-9) {
      best = sum;
      from = lo;
      to = hi;
    }
  }
  const centre = median(d.slice(from, to + 1).map((p) => p.d));
  const second = sums.reduce((m, s) => (Math.abs(s.at - centre) > 2 * W ? Math.max(m, s.w) : m), 0);
  let fit: TimeFit = { offset: centre, rate: 1 };
  let near = d.slice(from, to + 1);
  const offOf = (p: Pair, f: TimeFit) => p.a - (p.b * f.rate + f.offset);
  for (let k = 0, wide = W; k < 4; k++) {
    fit = line(near, fit);
    const off = near.map((p) => Math.abs(offOf(p, fit)));
    wide = Math.max(0.1, Math.min(wide, 4 * median(off) + 0.05));
    // Pairs that drift had put outside the window come in once the drift is known.
    near = d.filter((p) => Math.abs(offOf(p, fit)) <= wide);
    if (near.length < least) return null;
  }
  const seen = new Set<number>();
  let events = 0;
  for (const p of near) if (!seen.has(p.b)) {
    seen.add(p.b);
    events++;
  }
  if (events < least) return null;
  const off: number[] = near.map((p) => Math.abs(offOf(p, fit)));
  // Events of both, inside the time both have.
  const aSpan = [a.reduce((m, x) => Math.min(m, x.t), Infinity), a.reduce((m, x) => Math.max(m, x.t), -Infinity)];
  const could = new Set<number>();
  for (const p of pairs) {
    const t = p.b * fit.rate + fit.offset;
    if (t >= aSpan[0] - 1 && t <= aSpan[1] + 1) could.add(p.b);
  }
  // Too few to tell a drift from chance (`line`): what they are apart is how far off it can be.
  const few = near.length < 6 ? Math.max(...off) : 0;
  return { ...fit, sure: Math.max(0.01, few, (1.5 * median(off)) / Math.sqrt(Math.min(events, 25)) + 0.005), events, of: Math.max(events, could.size), rival: best > 0 ? second / best : 1 };
}

/** The line through the pairs: the drift by the median of slopes (kept only where it explains more), the offset by the median. */
function line(pairs: Pair[], was: TimeFit): TimeFit {
  const flat: TimeFit = { offset: median(pairs.map((p) => p.a - p.b)), rate: 1 };
  if (pairs.length < 6) return was.rate === 1 ? flat : { offset: median(pairs.map((p) => p.a - p.b * was.rate)), rate: was.rate };
  const s = [...pairs].sort((p, q) => p.b - q.b);
  const span = s[s.length - 1].b - s[0].b;
  const slopes: number[] = [];
  const step = Math.max(1, Math.floor(s.length / 60));
  for (let i = 0; i < s.length; i += step) for (let j = i + 1; j < s.length; j += step) if (s[j].b - s[i].b > span * 0.25) slopes.push((s[j].a - s[i].a) / (s[j].b - s[i].b));
  if (span < 60 || slopes.length < 6) return flat;
  const rate = median(slopes);
  if (Math.abs(rate - 1) > MAX_DRIFT) return flat;
  const bent: TimeFit = { rate, offset: median(pairs.map((p) => p.a - p.b * rate)) };
  const err = (f: TimeFit) => median(pairs.map((p) => Math.abs(p.a - p.b * f.rate - f.offset)));
  // A drift nothing speaks for is not claimed.
  return err(bent) < err(flat) * 0.7 - 0.002 ? bent : flat;
}

/** A person's way: rows in time order, the converter's guesses left out. */
export interface Way {
  label: number;
  t: Float64Array;
  row: Uint32Array;
}

/** Every person's way, by their label's index. */
export function waysOf(f: TableFacts, guessed = false): Map<number, Way> {
  const out = new Map<number, Way>();
  if (!f.person) return out;
  const skip = f.event?.labels.map((l) => !isSampleEvent(l));
  const count = new Uint32Array(f.person.labels.length);
  const use = (r: number) =>
    f.person!.ids[r] !== 0 && !(skip && skip[f.event!.ids[r]]) && (guessed || !f.guessed?.[r]) && Number.isFinite(f.time[r]) && Number.isFinite(f.x[r]) && Number.isFinite(f.y[r]);
  for (let r = 0; r < f.rows; r++) if (use(r)) count[f.person.ids[r]]++;
  const at = new Map<number, number>();
  for (let p = 1; p < count.length; p++) if (count[p]) {
    out.set(p, { label: p, t: new Float64Array(count[p]), row: new Uint32Array(count[p]) });
    at.set(p, 0);
  }
  for (let r = 0; r < f.rows; r++) {
    if (!use(r)) continue;
    const p: number = f.person.ids[r];
    const w = out.get(p)!;
    const i = at.get(p)!;
    w.t[i] = f.time[r];
    w.row[i] = r;
    at.set(p, i + 1);
  }
  for (const w of out.values()) {
    let sorted = true;
    for (let i = 1; i < w.t.length && sorted; i++) if (w.t[i] < w.t[i - 1]) sorted = false;
    if (sorted) continue;
    const order = [...w.row.keys()].sort((i, j) => w.t[i] - w.t[j] || i - j);
    const t = Float64Array.from(order, (i) => w.t[i]);
    const row = Uint32Array.from(order, (i) => w.row[i]);
    w.t = t;
    w.row = row;
  }
  return out;
}

/** The index of the last sample at or before `t`; -1 before the first. */
export function atOrBefore(a: Float64Array, t: number): number {
  let lo = 0;
  let hi = a.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (a[m] <= t) lo = m + 1;
    else hi = m;
  }
  return lo - 1;
}

/** How far apart a person is in the two recordings at a sample of the second; NaN where the first has no two samples round it. */
function gapAt(fa: TableFacts, wa: Way, fb: TableFacts, rb: number, t: number, reach = 2): number {
  const i = atOrBefore(wa.t, t);
  if (i < 0 || i + 1 >= wa.t.length || wa.t[i + 1] - wa.t[i] > reach) return NaN;
  const span = wa.t[i + 1] - wa.t[i];
  const k = span > 0 ? (t - wa.t[i]) / span : 0;
  const p = wa.row[i];
  const q = wa.row[i + 1];
  const dx = fa.x[p] + (fa.x[q] - fa.x[p]) * k - fb.x[rb];
  const dy = fa.y[p] + (fa.y[q] - fa.y[p]) * k - fb.y[rb];
  const dz = fa.z[p] + (fa.z[q] - fa.z[p]) * k - fb.z[rb];
  return Math.sqrt(dx * dx + dy * dy + (Number.isFinite(dz) ? dz * dz : 0));
}

/** Median distance of two ways once lined up, over at most `most` samples; how many were compared, and over how long. */
export function apartOf(fa: TableFacts, wa: Way, fb: TableFacts, wb: Way, fit: TimeFit, most = 200): { apart: number; n: number; seconds: number } {
  const step = Math.max(1, Math.floor(wb.t.length / most));
  const d: number[] = [];
  let from = 0;
  let to = 0;
  for (let i = 0; i < wb.t.length; i += step) {
    const g = gapAt(fa, wa, fb, wb.row[i], wb.t[i] * fit.rate + fit.offset);
    if (!Number.isFinite(g)) continue;
    if (!d.length) from = wb.t[i];
    to = wb.t[i];
    d.push(g);
  }
  return { apart: median(d), n: d.length, seconds: d.length ? to - from : 0 };
}

export interface SharedWay {
  a: Way;
  b: Way;
}

/** Of the ways of both, the samples where the person moved: standing still says nothing about time. */
function movingSamples(fb: TableFacts, shared: SharedWay[], most: number): { s: SharedWay; i: number }[] {
  const all: { s: SharedWay; i: number }[] = [];
  for (const s of shared) {
    const w = s.b;
    const step = Math.max(1, Math.floor(w.t.length / 400));
    for (let i = step; i < w.t.length; i += step) {
      const p: number = w.row[i - 1];
      const q: number = w.row[i];
      const dt = w.t[i] - w.t[i - 1];
      if (dt <= 0 || dt > 2) continue;
      if (Math.hypot(fb.x[q] - fb.x[p], fb.y[q] - fb.y[p]) > 0) all.push({ s, i });
    }
  }
  const step = Math.max(1, Math.floor(all.length / most));
  return all.filter((_, i) => i % step === 0);
}

/** The offset near `fit` that lays the same people's ways on each other best. */
export function fitPlaces(fa: TableFacts, fb: TableFacts, shared: SharedWay[], fit: TimeFit, reach: number): { fit: TimeFit; sure: number; apart: number; n: number } | null {
  const pts = movingSamples(fb, shared, 1500);
  if (pts.length < 20) return null;
  const cost = (sel: typeof pts, off: number) => {
    const d: number[] = [];
    for (const { s, i } of sel) {
      const g = gapAt(fa, s.a, fb, s.b.row[i], s.b.t[i] * fit.rate + fit.offset + off);
      if (Number.isFinite(g)) d.push(g);
    }
    return d.length >= Math.max(8, sel.length * 0.2) ? median(d) : Infinity;
  };
  const search = (sel: typeof pts): number | null => {
    let at = 0;
    let best = Infinity;
    for (let w = reach, step = reach / 10; step > 0.004; w = step * 1.5, step = w / 5) {
      const c = at;
      for (let o = c - w; o <= c + w + 1e-9; o += step) {
        const v = cost(sel, o);
        if (v < best - 1e-9) {
          best = v;
          at = o;
        }
      }
    }
    return Number.isFinite(best) ? at : null;
  };
  const whole = search(pts);
  if (whole === null) return null;
  // The same in parts of the match: how far they disagree is how sure it is, and a slope over them is drift.
  const byTime = [...pts].sort((p, q) => p.s.b.t[p.i] - q.s.b.t[q.i]);
  const K = Math.min(6, Math.floor(byTime.length / 40));
  const parts: { t: number; o: number }[] = [];
  for (let k = 0; k < K; k++) {
    const sel = byTime.slice(Math.floor((k * byTime.length) / K), Math.floor(((k + 1) * byTime.length) / K));
    const o = search(sel);
    if (o !== null) parts.push({ t: median(sel.map((p) => p.s.b.t[p.i])), o });
  }
  let out: TimeFit = { rate: fit.rate, offset: fit.offset + whole };
  let spread = parts.length >= 2 ? median(parts.map((p) => Math.abs(p.o - whole))) : reach / 10;
  if (parts.length >= 4) {
    const slopes: number[] = [];
    for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) if (parts[j].t - parts[i].t > 30) slopes.push((parts[j].o - parts[i].o) / (parts[j].t - parts[i].t));
    const m = median(slopes);
    const base = median(parts.map((p) => p.o - m * p.t));
    const left = median(parts.map((p) => Math.abs(p.o - m * p.t - base)));
    if (Number.isFinite(m) && Math.abs(fit.rate + m - 1) <= MAX_DRIFT && left < spread * 0.5 - 0.002) {
      out = { rate: fit.rate + m, offset: fit.offset + base };
      spread = left;
    }
  }
  const apart = median(pts.map(({ s, i }) => gapAt(fa, s.a, fb, s.b.row[i], s.b.t[i] * out.rate + out.offset)).filter(Number.isFinite));
  return { fit: out, sure: Math.max(0.005, (1.5 * spread) / Math.sqrt(Math.max(1, parts.length)) + 0.005), apart, n: pts.length };
}

/** People of both by the same name, their ways long enough to compare. */
export function sharedByName(fa: TableFacts, fb: TableFacts, wa: Map<number, Way>, wb: Map<number, Way>): SharedWay[] {
  if (!fa.person || !fb.person) return [];
  const by = new Map<string, number>();
  fa.person.labels.forEach((l, i) => l && by.set(l, i));
  const out: SharedWay[] = [];
  for (const [p, b] of wb) {
    const a = wa.get(by.get(fb.person.labels[p]) ?? -1);
    if (a && a.t.length >= 5 && b.t.length >= 5) out.push({ a, b });
  }
  return out;
}

/** The span of a table's times. */
export function spanOf(f: TableFacts): [number, number] {
  let a = Infinity;
  let b = -Infinity;
  for (let r = 0; r < f.rows; r++) {
    const t = f.time[r];
    if (t < a) a = t;
    if (t > b) b = t;
  }
  return [a, b];
}

/** Half of the ground's diagonal the table covers, table units: what "far apart" is measured against. */
export function extentOf(f: TableFacts): number {
  const x: number[] = [];
  const y: number[] = [];
  const step = Math.max(1, Math.floor(f.rows / 4000));
  for (let r = 0; r < f.rows; r += step) if (Number.isFinite(f.x[r]) && Number.isFinite(f.y[r])) {
    x.push(f.x[r]);
    y.push(f.y[r]);
  }
  if (!x.length) return 0;
  x.sort((a, b) => a - b);
  y.sort((a, b) => a - b);
  const q = (s: number[], k: number) => s[Math.min(s.length - 1, Math.floor(k * s.length))];
  return Math.hypot(q(x, 0.98) - q(x, 0.02), q(y, 0.98) - q(y, 0.02));
}

/** Lines `b` up with `a`. `real`: seconds between their starts by the computers' clocks, where both say. Null: no way found. */
export function align(fa: TableFacts, fb: TableFacts, real: number | null = null): Alignment | null {
  const wa = waysOf(fa);
  const wb = waysOf(fb);
  const shared = sharedByName(fa, fb, wa, wb);
  // Kills and deaths first by who and whom; without names in common, by what happened alone.
  let ev = fitEvents(anchorsOf(fa), anchorsOf(fb));
  if (!ev || ev.rival > 0.8) {
    const bare = fitEvents(anchorsOf(fa, false), anchorsOf(fb, false), 4);
    if (bare && bare.rival < 0.6 && (!ev || bare.events > ev.events)) ev = bare;
  }
  if (ev && ev.rival > 0.8 && ev.events < 6) ev = null;
  const start: { fit: TimeFit; by: Alignment['by']; sure: number } | null = ev
    ? { fit: { offset: ev.offset, rate: ev.rate }, by: 'events', sure: ev.sure }
    : (() => {
        const o = searchPlaces(fa, fb, shared);
        if (o !== null) return { fit: { offset: o, rate: 1 }, by: 'places' as const, sure: 1 };
        return real !== null ? { fit: { offset: real, rate: 1 }, by: 'clock' as const, sure: 2 } : null;
      })();
  if (!start) return null;
  const p = fitPlaces(fa, fb, shared, start.fit, Math.max(0.5, Math.min(3, start.sure * 6)));
  const n = shared.map((s) => apartOf(fa, s.a, fb, s.b, p?.fit ?? start.fit)).filter((x) => x.n >= 5);
  const apart = n.length ? median(n.map((x) => x.apart)) : null;
  // Places say it finer than events only when they agree with them, and among themselves.
  const agree = !!p && (start.by !== 'events' || Math.abs(p.fit.offset + p.fit.rate * midOf(fb) - (start.fit.offset + start.fit.rate * midOf(fb))) < Math.max(0.5, start.sure * 5));
  const usePlaces = agree && p!.sure < start.sure;
  const fit = usePlaces ? p!.fit : start.fit;
  return { ...fit, sure: usePlaces ? p!.sure : start.sure, by: start.by === 'clock' && usePlaces ? 'places' : start.by, events: ev?.events ?? 0, of: ev?.of ?? 0, apart, people: n.length };
}

const midOf = (f: TableFacts) => {
  const [a, b] = spanOf(f);
  return (a + b) / 2;
};

/** Without one event in common: the offset, over every overlap possible, that lays the same people's ways on each other. */
function searchPlaces(fa: TableFacts, fb: TableFacts, shared: SharedWay[]): number | null {
  const pts = movingSamples(fb, shared, 240);
  if (pts.length < 30) return null;
  const [a0, a1] = spanOf(fa);
  const [b0, b1] = spanOf(fb);
  const least = Math.min(30, 0.3 * Math.min(a1 - a0, b1 - b0));
  const wide = extentOf(fa);
  const cost = (o: number) => {
    const d: number[] = [];
    for (const { s, i } of pts) {
      const g = gapAt(fa, s.a, fb, s.b.row[i], s.b.t[i] + o);
      if (Number.isFinite(g)) d.push(g);
    }
    return d.length >= Math.max(15, pts.length * 0.15) ? median(d) : Infinity;
  };
  let best = Infinity;
  let at = 0;
  const all: { o: number; c: number }[] = [];
  for (let o = a0 - b1 + least; o <= a1 - b0 - least; o += 0.5) {
    const c = cost(o);
    all.push({ o, c });
    if (c < best) {
      best = c;
      at = o;
    }
  }
  const second = all.reduce((m, x) => (Math.abs(x.o - at) > 4 ? Math.min(m, x.c) : m), Infinity);
  // It must fit well, and clearly better than any other offset.
  return best < wide * 0.02 && best < second * 0.4 ? at : null;
}

/** Whether an event kind can only happen once at a time to somebody. */
export const isDeath = (label: string): boolean => {
  const k = eventKindOf(label);
  return k === 'death' || k === 'kill' || k === 'destroyed' || k === 'crash';
};
