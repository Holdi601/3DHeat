/**
 * Who is who in two recordings of one match, once their times are lined up (docs/same-match.md). A name both write is
 * the same person unless their places say otherwise (numbered bots: "Suspect 2" can be another one on each computer);
 * a person under two names is found by being in the same place all along, a numbered bot nobody saw twice by what
 * happened to it.
 */

import { apartOf, atOrBefore, extentOf, isSampleEvent, waysOf, type TimeFit, type Way } from './align';
import type { TableFacts } from './facts';
import { foldLookalikes, isNumbered, isPlaceholder, normName } from './names';

export interface Pairing {
  /** The second recording's person label to the first's. */
  same: Map<string, string>;
  /** Pairs found under two names. */
  renamed: { from: string; to: string; apart: number }[];
  /** Names both write for two different people. */
  split: string[];
  /**
   * Numbered people of the second recording ("Suspect 2") who can be one of the first's, and nothing shows which: laid
   * together, their kills would count twice and their places jump. Such recordings stay apart.
   */
  unsure: string[];
  /** The second's team label to the first's, where they differ ("ally" and "enemy" are each recorder's own view). */
  teams: Map<string, string>;
  /** People both recorded at the same moments, and how many of those were in the same place. */
  compared: number;
  together: number;
}

/** Further apart than this share of the ground covered, two tracks are two people. */
const FAR = 0.04;
/** Closer than this, they can be one. */
const NEAR = 0.006;
/** Samples that must be compared before places say anything. */
const ENOUGH = 8;
/** Seconds two tracks must go together before they are one person under two names: people pass each other. */
const TOGETHER_S = 10;

/** Seconds the same event can be apart in two recordings when it is to tell who somebody is. */
const SAME_EVENT_S = 1.5;

/** So many numbered people in one place by their numbers, and none elsewhere, before the numbers count for the rest. */
const SAME_NUMBERS = 3;

/**
 * Who `who` (a numbered person of the second recording) can be by what happened: an event of one kind at one moment,
 * with the same people where those are known, and only one such in either recording. How often, by both numbers.
 */
function byEvents(fa: TableFacts, fb: TableFacts, fit: TimeFit, freeA: ReadonlySet<number>, freeB: ReadonlySet<number>, known: ReadonlyMap<string, string>): Map<string, number> {
  const votes = new Map<string, number>();
  if (!fa.event || !fb.event || !fa.person || !fb.person) return votes;
  interface Ev {
    t: number;
    /** The one acting and the other party: a name of the first recording, or the number of somebody not known yet. */
    who: string | number;
    other: string | number | null;
  }
  const events = (f: TableFacts, time: (t: number) => number, free: ReadonlySet<number>, name: (l: string) => string) => {
    const by = new Map<string, Ev[]>();
    const labels = f.person!.labels;
    const at = new Map(labels.map((l, i) => [l, i]));
    const word = (l: string): string | number => {
      const i = at.get(l);
      return i !== undefined && free.has(i) ? i : normName(name(l));
    };
    const persons = labels.map(word);
    const others = f.other?.labels.map(word);
    const sample = f.event!.labels.map(isSampleEvent);
    for (let r = 0; r < f.rows; r++) {
      const e = f.event!.ids[r];
      const p = f.person!.ids[r];
      if (sample[e] || !p || !Number.isFinite(f.time[r])) continue;
      const o = f.other?.ids[r] ? others![f.other.ids[r]] : null;
      if (typeof persons[p] !== 'number' && typeof o !== 'number') continue;
      const k = f.event!.labels[e].toLowerCase();
      const l = by.get(k);
      const x = { t: time(f.time[r]), who: persons[p], other: o };
      if (l) l.push(x);
      else by.set(k, [x]);
    }
    for (const l of by.values()) l.sort((x, y) => x.t - y.t);
    return by;
  };
  const ea = events(fa, (t) => t, freeA, (l) => l);
  const eb = events(fb, (t) => t * fit.rate + fit.offset, freeB, (l) => known.get(l) ?? l);
  // Somebody known in one and not in the other is no match: the one not known is not among those the other knows.
  const fits = (x: string | number | null, y: string | number | null) => x === null || y === null || (typeof x === 'number' ? typeof y === 'number' : x === y);
  for (const [k, lb] of eb) {
    const la = ea.get(k);
    if (!la) continue;
    const ta = Float64Array.from(la, (x) => x.t);
    const tb = Float64Array.from(lb, (x) => x.t);
    const only = (l: Ev[], t: Float64Array, x: Ev): Ev | null => {
      let one: Ev | null = null;
      for (let i = atOrBefore(t, x.t - SAME_EVENT_S) + 1; i < l.length && l[i].t <= x.t + SAME_EVENT_S; i++) {
        if (!fits(l[i].who, x.who) || !fits(l[i].other, x.other)) continue;
        if (one) return null;
        one = l[i];
      }
      return one;
    };
    for (const b of lb) {
      const a = only(la, ta, b);
      if (!a || only(lb, tb, a) !== b) continue;
      for (const [p, q] of [[a.who, b.who], [a.other, b.other]]) if (typeof p === 'number' && typeof q === 'number') votes.set(`${p}|${q}`, (votes.get(`${p}|${q}`) ?? 0) + 1);
    }
  }
  return votes;
}

const teamsOf = (f: TableFacts): Map<number, number> => {
  const votes = new Map<number, Map<number, number>>();
  if (f.person && f.team)
    for (let r = 0; r < f.rows; r++) {
      const p = f.person.ids[r];
      const t = f.team.ids[r];
      if (!p || !t) continue;
      let v = votes.get(p);
      if (!v) votes.set(p, (v = new Map()));
      v.set(t, (v.get(t) ?? 0) + 1);
    }
  return new Map([...votes].map(([p, v]) => [p, [...v].sort((a, b) => b[1] - a[1])[0][0]]));
};

export function pairPeople(fa: TableFacts, fb: TableFacts, fit: TimeFit, recorderA: string | null = null, recorderB: string | null = null): Pairing {
  const out: Pairing = { same: new Map(), renamed: [], split: [], unsure: [], teams: new Map(), compared: 0, together: 0 };
  if (!fa.person || !fb.person) return out;
  const wa = waysOf(fa, true);
  const wb = waysOf(fb, true);
  const wide = Math.max(extentOf(fa), extentOf(fb), 1e-9);
  const la = fa.person.labels;
  const lb = fb.person.labels;
  const far = (a: Way | undefined, b: Way | undefined): { apart: number; n: number; seconds: number } => (a && b ? apartOf(fa, a, fb, b, fit) : { apart: NaN, n: 0, seconds: 0 });
  const usedA = new Set<number>();
  const doneB = new Set<number>();
  const take = (p: number, q: number) => {
    out.same.set(lb[q], la[p]);
    usedA.add(p);
    doneB.add(q);
  };
  /** One name each: same person unless their places say no. */
  const tryPair = (p: number, q: number): boolean => {
    const d = far(wa.get(p), wb.get(q));
    if (d.n >= ENOUGH) {
      out.compared++;
      if (d.apart > wide * FAR) return false;
      out.together++;
    }
    take(p, q);
    return true;
  };
  const mine = (label: string, recorder: string | null) => isPlaceholder(label) && !(recorder && normName(recorder) === normName(label));

  // The recorder a video calls "me", by the name the other recording knows them by.
  const byName = (labels: string[], name: string) => labels.findIndex((l) => l !== '' && normName(l) === normName(name));
  if (recorderB) {
    const q = lb.findIndex((l) => l !== '' && mine(l, recorderB));
    const p = byName(la, recorderB);
    if (q > 0 && p > 0 && tryPair(p, q)) out.renamed.push({ from: lb[q], to: la[p], apart: far(wa.get(p), wb.get(q)).apart });
  }
  if (recorderA) {
    const p = la.findIndex((l) => l !== '' && mine(l, recorderA));
    const q = byName(lb, recorderA);
    if (p > 0 && q > 0 && !usedA.has(p) && !doneB.has(q) && tryPair(p, q)) out.renamed.push({ from: lb[q], to: la[p], apart: far(wa.get(p), wb.get(q)).apart });
  }

  // The same label, then the same name written differently, then, where one was read off a picture, letters a picture
  // confuses ("I" and "l" are two people otherwise). Numbers wait: see below.
  const read = [fa, fb].some((f) => /hud/i.test(String(f.hints?.kind ?? '')));
  for (const key of [(s: string) => s, normName, ...(read ? [foldLookalikes] : [])]) {
    const at = new Map<string, number[]>();
    la.forEach((l, p) => {
      if (!l || usedA.has(p) || mine(l, recorderA) || isNumbered(l)) return;
      const k = key(l);
      const g = at.get(k);
      if (g) g.push(p);
      else at.set(k, [p]);
    });
    const twice = new Map<string, number>();
    lb.forEach((l, q) => l && !doneB.has(q) && twice.set(key(l), (twice.get(key(l)) ?? 0) + 1));
    for (let q = 1; q < lb.length; q++) {
      if (doneB.has(q) || !lb[q] || mine(lb[q], recorderB) || isNumbered(lb[q])) continue;
      const g = at.get(key(lb[q]));
      // A life each (`Name #id`) is told apart by the full label only; one name for several is no evidence.
      if (!g || g.length !== 1 || usedA.has(g[0]) || (key !== normName && key !== foldLookalikes ? false : (twice.get(key(lb[q])) ?? 0) > 1)) continue;
      if (tryPair(g[0], q)) {
        if (la[g[0]] !== lb[q]) out.renamed.push({ from: lb[q], to: la[g[0]], apart: far(wa.get(g[0]), wb.get(q)).apart });
      } else if (key(la[g[0]]) === key(lb[q])) out.split.push(lb[q]);
    }
  }

  // Numbered people of both: whether the numbers are the same ones on both computers, as far as places tell.
  const numberA = new Map(la.flatMap((l, p) => (l && isNumbered(l) && !usedA.has(p) ? [[normName(l), p] as const] : [])));
  const numberB = lb.flatMap((l, q) => (l && isNumbered(l) && !doneB.has(q) && numberA.has(normName(l)) ? [[numberA.get(normName(l))!, q] as const] : []));
  let alike = 0;
  let unlike = 0;
  for (const [p, q] of numberB) {
    const d = far(wa.get(p), wb.get(q));
    if (d.n < ENOUGH) continue;
    if (d.apart > wide * FAR) unlike++;
    else alike++;
  }
  const byNumber = () => {
    for (const [p, q] of numberB) if (!usedA.has(p) && !doneB.has(q) && tryPair(p, q) && la[p] !== lb[q]) out.renamed.push({ from: lb[q], to: la[p], apart: far(wa.get(p), wb.get(q)).apart });
  };
  // Three of three in their places are no accident; one of two can be.
  if (alike >= SAME_NUMBERS && unlike === 0) byNumber();

  // Under two names: in one place all along, and nobody else nearly as close.
  const freeA = [...wa.keys()].filter((p) => !usedA.has(p));
  const freeB = [...wb.keys()].filter((q) => !doneB.has(q) && wb.get(q)!.t.length >= ENOUGH);
  if (freeA.length && freeB.length && freeA.length * freeB.length <= 250_000) {
    const all: { p: number; q: number; d: number; still: boolean }[] = [];
    const span = (f: TableFacts, w: Way): [number, number, number, number] => {
      const s: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
      for (const r of w.row) {
        s[0] = Math.min(s[0], f.x[r]);
        s[1] = Math.min(s[1], f.y[r]);
        s[2] = Math.max(s[2], f.x[r]);
        s[3] = Math.max(s[3], f.y[r]);
      }
      return s;
    };
    const sa = new Map(freeA.map((p) => [p, span(fa, wa.get(p)!)]));
    const near = wide * NEAR;
    for (const q of freeB) {
      const b = wb.get(q)!;
      const bb = span(fb, b);
      const moved = Math.hypot(bb[2] - bb[0], bb[3] - bb[1]) > near * 4;
      for (const p of freeA) {
        const s = sa.get(p)!;
        if (bb[0] > s[2] + near || bb[2] < s[0] - near || bb[1] > s[3] + near || bb[3] < s[1] - near) continue;
        const d = far(wa.get(p), b);
        if (d.n < ENOUGH || d.seconds < TOGETHER_S || !(d.apart <= near)) continue;
        all.push({ p, q, d: d.apart, still: !moved });
      }
    }
    all.sort((x, y) => x.d - y.d || x.p - y.p || x.q - y.q);
    for (const x of all) {
      if (usedA.has(x.p) || doneB.has(x.q)) continue;
      const rival = all.find((y) => y !== x && ((y.p === x.p && !doneB.has(y.q)) || (y.q === x.q && !usedA.has(y.p))));
      // Somebody who never moved is as close to anyone standing there: only where nobody else does.
      if (rival && (x.still || rival.d < Math.max(x.d * 2, near * 0.1))) continue;
      take(x.p, x.q);
      out.compared++;
      out.together++;
      out.renamed.push({ from: lb[x.q], to: la[x.p], apart: x.d });
    }
  }

  // Numbered people never seen by both long enough: by what happened to them, those told apart by it.
  const numbersOf = (labels: string[], done: ReadonlySet<number>) => new Set(labels.flatMap((l, i) => (l && isNumbered(l) && !done.has(i) ? [i] : [])));
  for (let round = 0; round < 3; round++) {
    const votes = byEvents(fa, fb, fit, numbersOf(la, usedA), numbersOf(lb, doneB), out.same);
    const all = [...votes].map(([k, n]) => ({ p: Number(k.slice(0, k.indexOf('|'))), q: Number(k.slice(k.indexOf('|') + 1)), n })).sort((x, y) => y.n - x.n || x.p - y.p || x.q - y.q);
    let found = 0;
    for (const x of all) {
      if (usedA.has(x.p) || doneB.has(x.q) || all.some((y) => y !== x && (y.p === x.p || y.q === x.q) && y.n * 2 > x.n)) continue;
      const d = far(wa.get(x.p), wb.get(x.q));
      if (d.n >= ENOUGH && d.apart > wide * FAR) continue;
      take(x.p, x.q);
      found++;
      if (la[x.p] !== lb[x.q]) {
        out.renamed.push({ from: lb[x.q], to: la[x.p], apart: d.apart });
      }
    }
    if (!found) break;
  }
  // Who is left on both sides, and no place says they are two: one of them can be the other.
  const leftA = [...numbersOf(la, usedA)];
  for (const q of numbersOf(lb, doneB))
    if (leftA.some((p) => { const d = far(wa.get(p), wb.get(q)); return d.n < ENOUGH || d.apart <= wide * FAR; })) out.unsure.push(lb[q]);
    else if (numberA.has(normName(lb[q]))) out.split.push(lb[q]);
  // Named by an event only (whom somebody shot), never seen as a person of that recording: nothing says who that is.
  const only = (f: TableFacts) => { const has = new Set(f.person!.labels.map(normName)); return (f.other?.labels ?? []).filter((l) => l && isNumbered(l) && !has.has(normName(l))); };
  const onlyA = only(fa);
  const onlyB = only(fb);
  if (onlyB.length && (leftA.length || onlyA.length)) out.unsure.push(...onlyB);
  else if (onlyA.length && out.same.size < lb.filter(Boolean).length && numbersOf(lb, doneB).size) out.unsure.push(...onlyA);

  // Sides: what each recording calls the team of the same people.
  if (fa.team && fb.team) {
    const ta = teamsOf(fa);
    const tb = teamsOf(fb);
    const votes = new Map<string, Map<string, number>>();
    const at = new Map(la.map((l, i) => [l, i]));
    lb.forEach((l, q) => {
      const p = at.get(out.same.get(l) ?? '\u0000');
      const a = p === undefined ? undefined : ta.get(p);
      const b = tb.get(q);
      if (a === undefined || b === undefined) return;
      const k = fb.team!.labels[b];
      let v = votes.get(k);
      if (!v) votes.set(k, (v = new Map()));
      const to = fa.team!.labels[a];
      v.set(to, (v.get(to) ?? 0) + 1);
    });
    const most = [...votes].map(([k, v]) => [k, [...v].sort((x, y) => y[1] - x[1])[0]] as const);
    const targets = new Set(most.map(([, m]) => m[0]));
    // One team to one team, or none is renamed.
    if (targets.size === most.length) for (const [k, m] of most) if (k !== m[0]) out.teams.set(k, m[0]);
    // The side nobody of both was on is the one left over.
    const restB = fb.team.labels.filter((l) => l && !votes.has(l));
    const restA = fa.team.labels.filter((l) => l && !targets.has(l));
    if (out.teams.size && restB.length === 1 && restA.length === 1 && restB[0] !== restA[0]) out.teams.set(restB[0], restA[0]);
  }
  return out;
}
