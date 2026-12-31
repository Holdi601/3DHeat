/**
 * Which rows of several recordings make the one match (docs/same-match.md): each person once at each moment, from the
 * best source; each event once, however many saw it. Nothing is averaged and nothing invented: every row of the
 * result is a row of one of the recordings.
 */

import { eventKindOf, type EventKind } from '../data/canonical';
import { atOrBefore, extentOf, isSampleEvent, median, spanOf } from './align';
import type { TableFacts } from './facts';
import { normName } from './names';

export interface PlanInput {
  facts: TableFacts;
  /** The row's time on the first recording's clock. */
  time: (t: number) => number;
  /** How far off that can be, seconds. */
  sure: number;
  /** The person label a label of this recording is in the result. */
  person: (label: string) => string;
  /** The same for names in other columns. */
  name: (name: string) => string;
  /** The recorder's person label in the result; null for a server's. */
  recorder: string | null;
  /** What this recording is called where its facts differ. */
  title: string;
}

export interface PlanFile {
  /** Rows of the result out of this recording. */
  keep: Uint8Array;
  /** For each row kept: the recordings that hold it, a bit each. */
  seen: Uint32Array;
  /** What another recording says otherwise, by row. */
  differs: Map<number, string>;
}

/** An empty cell of a kept row takes what the same event has in another recording. */
export interface Fill {
  file: number;
  row: number;
  from: number;
  fromRow: number;
}

export interface MergePlan {
  files: PlanFile[];
  fills: Fill[];
  counts: { rows: number[]; kept: number[]; events: number; twice: number; filled: number; differ: number };
}

/** The recordings a merge can hold: a bit each. */
export const MAX_RECORDINGS = 16;

const OWN_KNOWS: ReadonlySet<EventKind> = new Set<EventKind>(['fire', 'launch']);
const ONCE: ReadonlySet<EventKind> = new Set<EventKind>(['kill', 'death', 'destroyed', 'crash', 'eject']);

/** Seconds two recordings may put the same event apart, the clocks lined up. */
export function toleranceOf(kind: EventKind, sure: number): number {
  const more = Math.min(1, 2 * sure);
  if (ONCE.has(kind)) return 1.5 + more;
  if (kind === 'fire' || kind === 'launch' || kind === 'hit' || kind === 'explosion') return 0.35 + more;
  return 0.6 + more;
}

interface Ev {
  file: number;
  row: number;
  t: number;
  other: string;
  weapon: string;
  what: string;
  value: number;
  id: number;
  health: number;
  x: number;
  y: number;
  /** The recordings that hold it. */
  seen: number;
}

const DIFFERENT = Infinity;

/** How unlike two events are, in seconds; `DIFFERENT` when they cannot be the same one. */
function unlike(a: Ev, b: Ev, kind: EventKind, named: boolean, far: number): number {
  const once = ONCE.has(kind);
  let c = Math.abs(a.t - b.t);
  if (a.other && b.other && a.other !== b.other) {
    if (!once || kind === 'kill') return DIFFERENT;
    c += 0.3;
  }
  if (a.what && b.what && a.what !== b.what) {
    if (!once) return DIFFERENT;
    c += 0.1;
  }
  if (a.weapon && b.weapon && a.weapon !== b.weapon) c += once ? 0.2 : 0.3;
  if (Number.isFinite(a.value) && Number.isFinite(b.value) && Math.abs(a.value - b.value) > 0.01 * Math.max(1, Math.abs(a.value))) c += once ? 0 : 0.35;
  // Nobody's event: it must be in the same place.
  if (!named && Number.isFinite(a.x) && Number.isFinite(b.x) && Math.hypot(a.x - b.x, a.y - b.y) > far) return DIFFERENT;
  return c;
}

/** Seconds within which the same number is the same shot: numbers begin again in a new match, not within one. */
const SAME_ID_S = 15;

/**
 * The kinds of event whose numbers (`TableFacts.id`) are the game's own, the same in both recordings (`f` and `g`):
 * where both have a person's number, it is nearly always the same moment. Elsewhere a number is each file's own count,
 * and the more one file misses the further apart the moments of its numbers are.
 */
function numberedKinds(events: ReadonlyMap<string, Ev[][]>, f: number, g: number): Set<string> {
  const n = new Map<string, { all: number; near: number; at: number }>();
  for (const [key, byFile] of events) {
    const mine = byFile[f];
    if (!mine.length) continue;
    const theirs = new Map<number, number[]>();
    for (const e of byFile[g]) if (Number.isFinite(e.id)) (theirs.get(e.id) ?? theirs.set(e.id, []).get(e.id)!).push(e.t);
    if (!theirs.size) continue;
    const kind = key.slice(0, key.indexOf('\u0000'));
    let c = n.get(kind);
    if (!c) n.set(kind, (c = { all: 0, near: 0, at: 0 }));
    for (const e of mine) {
      const t = theirs.get(e.id);
      if (!t) continue;
      const off = t.reduce((m, x) => Math.min(m, Math.abs(x - e.t)), Infinity);
      c.all++;
      if (off <= SAME_ID_S) c.near++;
      if (off <= 0.1) c.at++;
    }
  }
  return new Set([...n].filter(([, c]) => c.all >= 10 && c.near >= 0.9 * c.all && c.at >= 0.5 * c.all).map(([k]) => k));
}

/** Seconds within which damage learned of late (a target out of sight, then seen again with less health) is the damage others saw happen. */
const LATE_S = 90;

type Losses = Map<string, Ev[]>;

const lossesOf = (all: readonly Ev[]): Losses => {
  const m: Losses = new Map();
  for (const e of all) if (e.value > 0 && Number.isFinite(e.health)) (m.get(e.other) ?? m.set(e.other, []).get(e.other)!).push(e);
  return m;
};

/**
 * Whether the health a hit took is counted already: the stretch between what was left and what was there before
 * lies mostly in the stretches of the hits known. One hit seen late as a sum of three is then not counted a second time.
 */
function isKnownLoss(known: Losses, e: Ev): boolean {
  if (!(e.value > 0) || !Number.isFinite(e.health)) return false;
  const lo = e.health;
  const hi = e.health + e.value;
  const parts: [number, number][] = [];
  for (const k of known.get(e.other) ?? []) {
    if (Math.abs(k.t - e.t) > LATE_S) continue;
    const a = Math.max(lo, k.health);
    const b = Math.min(hi, k.health + k.value);
    if (b > a) parts.push([a, b]);
  }
  parts.sort((a, b) => a[0] - b[0]);
  let sum = 0;
  let to = lo;
  for (const [a, b] of parts) {
    if (b <= to) continue;
    sum += b - Math.max(a, to);
    to = b;
  }
  return sum > 0.5 * e.value;
}

interface Pair {
  a: Ev;
  b: Ev;
  c: number;
  /** The game's number says it. */
  byId: boolean;
}

/** How many others are looked at for the place of one shot. */
const MOST_MOVED = 64;

/**
 * Of the possible pairs (the likeliest first) those that hold: each event in one. `all`: where one would be left over
 * only because its partner went to a neighbour that could have another, they move up. In a burst the nearest is now
 * and then the next round's, and the one left at its end was a shot nobody fired.
 */
function nearestFirst(pairs: readonly Pair[], all: boolean): Iterable<Pair> {
  const ofA = new Map<Ev, Pair>();
  const ofB = new Map<Ev, Pair>();
  const can = new Map<Ev, Pair[]>();
  for (const p of pairs) {
    (can.get(p.b) ?? can.set(p.b, []).get(p.b)!).push(p);
    if (ofA.has(p.a) || ofB.has(p.b)) continue;
    ofA.set(p.a, p);
    ofB.set(p.b, p);
  }
  if (!all) return ofB.values();
  const place = (b: Ev, met: Set<Ev>): boolean => {
    for (const p of can.get(b)!) {
      if (met.has(p.a) || met.size >= MOST_MOVED) continue;
      met.add(p.a);
      const q = ofA.get(p.a);
      if (q && (q.byId || !place(q.b, met))) continue;
      ofA.set(p.a, p);
      ofB.set(b, p);
      return true;
    }
    return false;
  };
  for (const b of can.keys()) if (!ofB.has(b)) place(b, new Set());
  return ofB.values();
}

export function planMerge(input: PlanInput[]): MergePlan {
  if (input.length > MAX_RECORDINGS) throw new Error('too many recordings of one match');
  const files: PlanFile[] = input.map((i) => ({ keep: new Uint8Array(i.facts.rows), seen: new Uint32Array(i.facts.rows), differs: new Map() }));
  const fills: Fill[] = [];
  const counts: MergePlan['counts'] = { rows: input.map((i) => i.facts.rows), kept: input.map(() => 0), events: 0, twice: 0, filled: 0, differ: 0 };

  // Every person of all, by the label they have in the result.
  const idOf = new Map<string, number>([['', 0]]);
  const people: number[][] = input.map((i) =>
    (i.facts.person?.labels ?? ['']).map((l) => {
      const to = l ? i.person(l) : '';
      let id = idOf.get(to);
      if (id === undefined) idOf.set(to, (id = idOf.size));
      return id;
    }),
  );
  const recorder = input.map((i) => {
    if (!i.recorder) return -1;
    const exact = idOf.get(i.recorder);
    if (exact !== undefined) return exact;
    return -1;
  });
  // A recorder is several tracks where a track is a life (`Name #id`): every track of that name is theirs.
  const ownNames = input.map((i) => (i.recorder ? normName(i.recorder) : null));
  const labelOf = [...idOf.keys()];
  const isOwn = (file: number, person: number) => person > 0 && (recorder[file] === person || (ownNames[file] !== null && normName(labelOf[person]) === ownNames[file]));

  // ---------------------------------------------------------------- places
  interface Track {
    file: number;
    real: { t: number; row: number }[];
    guess: { t: number; row: number }[];
  }
  const tracks = new Map<number, Track[]>();
  const kinds: { sample: boolean[]; kind: EventKind[] }[] = input.map((i) => {
    const l = i.facts.event?.labels ?? [''];
    return { sample: l.map(isSampleEvent), kind: l.map(eventKindOf) };
  });
  const spans = input.map((i) => {
    const [a, b] = spanOf(i.facts);
    return [i.time(a), i.time(b)] as const;
  });
  const events = new Map<string, Ev[][]>();
  const nameOf = input.map(() => new Map<number, string>());
  const other = (f: number, r: number): string => {
    const o = input[f].facts.other;
    if (!o || !o.ids[r]) return '';
    let v = nameOf[f].get(o.ids[r]);
    if (v === undefined) nameOf[f].set(o.ids[r], (v = normName(input[f].name(o.labels[o.ids[r]]))));
    return v;
  };

  for (let f = 0; f < input.length; f++) {
    const { facts, time } = input[f];
    for (let r = 0; r < facts.rows; r++) {
      const e = facts.event?.ids[r] ?? 0;
      const p = people[f][facts.person?.ids[r] ?? 0];
      const t = time(facts.time[r]);
      if (kinds[f].sample[e]) {
        if (p === 0) {
          // Nobody's row over and over (an effect, a thing lying there): the first recording's, others' only where it was not running.
          const before = spans.slice(0, f).some(([a, b]) => t >= a && t <= b);
          if (!before) files[f].keep[r] = 1;
          continue;
        }
        let l = tracks.get(p);
        if (!l) tracks.set(p, (l = []));
        let k = l[l.length - 1];
        if (!k || k.file !== f) l.push((k = { file: f, real: [], guess: [] }));
        const placed = Number.isFinite(facts.x[r]) && Number.isFinite(facts.y[r]);
        (facts.guessed?.[r] || !placed ? k.guess : k.real).push({ t, row: r });
        continue;
      }
      const key = `${facts.event!.labels[e].toLowerCase()}\u0000${p}`;
      let l = events.get(key);
      if (!l) events.set(key, (l = input.map(() => [])));
      l[f].push({
        file: f,
        row: r,
        t,
        other: other(f, r),
        weapon: facts.weapon ? facts.weapon.labels[facts.weapon.ids[r]] : '',
        what: facts.what ? facts.what.labels[facts.what.ids[r]] : '',
        value: facts.value ? facts.value[r] : NaN,
        id: facts.id ? facts.id[r] : NaN,
        health: facts.health ? facts.health[r] : NaN,
        x: facts.x[r],
        y: facts.y[r],
        seen: 1 << f,
      });
    }
  }

  const byTime = (a: { t: number; row: number }, b: { t: number; row: number }) => a.t - b.t || a.row - b.row;
  for (const [person, list] of tracks) {
    for (const k of list) {
      k.real.sort(byTime);
      k.guess.sort(byTime);
    }
    if (list.length === 1) {
      for (const x of list[0].real) files[list[0].file].keep[x.row] = 1;
      for (const x of list[0].guess) files[list[0].file].keep[x.row] = 1;
      continue;
    }
    // Their own recording first, then whoever saw them most.
    const order = [...list].sort((a, b) => Number(isOwn(b.file, person)) - Number(isOwn(a.file, person)) || b.real.length - a.real.length || a.file - b.file);
    let taken: { t: Float64Array; file: Uint8Array } = { t: new Float64Array(0), file: new Uint8Array(0) };
    const add = (rows: { t: number; row: number }[], file: number) => {
      if (!rows.length) return;
      const t = new Float64Array(taken.t.length + rows.length);
      const who = new Uint8Array(t.length);
      let i = 0;
      let j = 0;
      for (let k = 0; k < t.length; k++) {
        if (j >= rows.length || (i < taken.t.length && taken.t[i] <= rows[j].t)) {
          t[k] = taken.t[i];
          who[k] = taken.file[i++];
        } else {
          t[k] = rows[j++].t;
          who[k] = file;
        }
      }
      taken = { t, file: who };
      for (const x of rows) files[file].keep[x.row] = 1;
    };
    /** Rows of `rows` that fall where nobody better saw the person. */
    const gaps = (rows: { t: number; row: number }[], hole: number) =>
      rows.filter((x) => {
        const i = atOrBefore(taken.t, x.t);
        const before = i >= 0 ? taken.t[i] : -Infinity;
        const after = i + 1 < taken.t.length ? taken.t[i + 1] : Infinity;
        return after - before > hole && x.t - before > hole / 2 && after - x.t > hole / 2;
      });
    const holeOf = (k: Track): number => {
      const d: number[] = [];
      const step = Math.max(1, Math.floor(k.real.length / 500));
      for (let i = step; i < k.real.length; i += step) d.push(k.real[i].t - k.real[i - 1].t);
      const m = median(d.filter((x) => x > 0));
      return Math.min(5, Math.max(1, Number.isFinite(m) ? 3 * m : 1));
    };
    let hole = 1;
    order.forEach((k, i) => {
      if (!k.real.length) return;
      hole = Math.max(hole, holeOf(k));
      add(i === 0 ? k.real : gaps(k.real, hole), k.file);
    });
    // Guessed places last: the best source's own, unless another saw the person there; others' where nothing is.
    order.forEach((k, i) => {
      if (!k.guess.length) return;
      if (i > 0) {
        add(gaps(k.guess, hole), k.file);
        return;
      }
      add(
        k.guess.filter((x) => {
          const at = atOrBefore(taken.t, x.t);
          const foreign = (j: number) => j >= 0 && j < taken.t.length && taken.file[j] !== k.file && Math.abs(taken.t[j] - x.t) < hole;
          return !foreign(at) && !foreign(at + 1);
        }),
        k.file,
      );
    });
  }

  // ---------------------------------------------------------------- events
  const wide = Math.max(...input.map((i) => extentOf(i.facts)));
  // By two recordings: a third one's numbers can be its own count, or missing.
  const numbered = input.map((_, f) => input.slice(0, f).map((_x, g) => numberedKinds(events, f, g)));
  const sameNumbers = (f: number, g: number, k: string): boolean => (f === g ? true : f > g ? numbered[f][g].has(k) : numbered[g][f].has(k));
  for (const [key, byFile] of events) {
    const cut = key.indexOf('\u0000');
    const kind = eventKindOf(key.slice(0, cut));
    const person = Number(key.slice(cut + 1));
    const order = byFile.map((l, f) => ({ l, f })).filter((x) => x.l.length);
    // Damage first from whoever saw most of it step by step; else the first recording's.
    order.sort((a, b) => Number(isOwn(b.f, person)) - Number(isOwn(a.f, person)) || (kind === 'damage' ? b.l.length - a.l.length : 0) || a.f - b.f);
    const all: Ev[] = [];
    const sorted = (l: Ev[]) => l.sort((a, b) => a.t - b.t || a.row - b.row);
    for (const [n, { l, f }] of order.entries()) {
      sorted(l);
      if (n === 0) {
        all.push(...l);
        continue;
      }
      const tol = toleranceOf(kind, Math.max(input[f].sure, 0));
      const free: Ev[] = [];
      // The nearest first over the whole list, not the first that fits: a burst keeps its order.
      const pairs: Pair[] = [];
      const idWith = input.map((_, g) => sameNumbers(f, g, key.slice(0, cut)));
      const byId = (a: Ev, b: Ev) => idWith[a.file] && Number.isFinite(a.id) && Number.isFinite(b.id);
      let lo = 0;
      const had = all.length;
      if (order.slice(0, n).some((x) => idWith[x.f])) {
        const at = new Map<number, Ev[]>();
        for (const a of all) if (idWith[a.file] && Number.isFinite(a.id)) (at.get(a.id) ?? at.set(a.id, []).get(a.id)!).push(a);
        for (const b of l) for (const a of at.get(b.id) ?? []) if (Math.abs(a.t - b.t) <= SAME_ID_S) pairs.push({ a, b, c: Math.abs(a.t - b.t) + (Math.abs(a.value - b.value) > 0.001 * Math.abs(a.value) ? 0.01 : 0), byId: true });
      }
      for (const b of l) {
        while (lo < had && all[lo].t < b.t - tol) lo++;
        for (let i = lo; i < had && all[i].t <= b.t + tol; i++) {
          if (byId(all[i], b)) continue;
          const c = unlike(all[i], b, kind, person > 0, wide * 0.01);
          if (c <= tol) pairs.push({ a: all[i], b, c, byId: false });
        }
      }
      pairs.sort((p, q) => p.c - q.c || p.b.t - q.b.t || p.a.t - q.a.t || p.b.row - q.b.row || p.a.row - q.a.row);
      const paired = new Set<Ev>();
      for (const { a, b, byId: numberSaysIt } of nearestFirst(pairs, OWN_KNOWS.has(kind))) {
        paired.add(b);
        a.seen |= 1 << f;
        counts.twice++;
        // A shell first seen in the air is the same shot: the one seen from the muzzle stands for it.
        if (numberSaysIt && b.t < a.t - 0.1 && !isOwn(a.file, person)) {
          fills.push({ file: b.file, row: b.row, from: a.file, fromRow: a.row });
          const was = files[a.file].differs.get(a.row);
          if (was) {
            files[a.file].differs.delete(a.row);
            files[b.file].differs.set(b.row, was);
          }
          Object.assign(a, { file: b.file, row: b.row, t: b.t, x: b.x, y: b.y, value: b.value, weapon: b.weapon || a.weapon, other: b.other || a.other, what: b.what || a.what });
          continue;
        }
        fills.push({ file: a.file, row: a.row, from: b.file, fromRow: b.row });
        const said: string[] = [];
        if (a.other && b.other && a.other !== b.other) said.push(input[f].facts.other!.labels[input[f].facts.other!.ids[b.row]]);
        if (a.weapon && b.weapon && a.weapon !== b.weapon) said.push(b.weapon);
        if (Number.isFinite(a.value) && Number.isFinite(b.value) && !numberSaysIt && Math.abs(a.value - b.value) > 0.01 * Math.max(1, Math.abs(a.value))) said.push(String(Number(b.value.toPrecision(6))));
        if (said.length) {
          const was = files[a.file].differs.get(a.row);
          files[a.file].differs.set(a.row, `${was ? `${was}; ` : ''}${input[f].title}: ${said.join(', ')}`);
          counts.differ++;
        }
      }
      // A player's own recording has every shot they fired: one it lacks while it ran is no shot of theirs.
      const own = order.slice(0, n).filter((x) => isOwn(x.f, person));
      const lost = kind === 'damage' ? lossesOf(all) : null;
      for (const b of l) {
        if (paired.has(b)) continue;
        if (lost && isKnownLoss(lost, b)) {
          counts.twice++;
          continue;
        }
        if (OWN_KNOWS.has(kind) && own.some((x) => b.t > spans[x.f][0] + 1 && b.t < spans[x.f][1] - 1)) continue;
        free.push(b);
      }
      all.push(...free);
      sorted(all);
    }
    for (const e of all) {
      files[e.file].keep[e.row] = 1;
      files[e.file].seen[e.row] = e.seen;
      counts.events++;
    }
  }

  files.forEach((p, f) => {
    let n = 0;
    for (let r = 0; r < p.keep.length; r++) if (p.keep[r]) {
      n++;
      if (!p.seen[r]) p.seen[r] = 1 << f;
    }
    counts.kept[f] = n;
  });
  counts.filled = fills.length;
  return { files, fills, counts };
}
