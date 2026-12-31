/**
 * Who is who in two recordings of one match, once their times are lined up (docs/same-match.md). A name both write is
 * the same person unless their places say otherwise (numbered bots: "Suspect 2" can be another one on each computer);
 * a person under two names is found by being in the same place all along.
 */

import { apartOf, extentOf, waysOf, type TimeFit, type Way } from './align';
import type { TableFacts } from './facts';
import { foldLookalikes, isPlaceholder, normName } from './names';

export interface Pairing {
  /** The second recording's person label to the first's. */
  same: Map<string, string>;
  /** Pairs found under two names. */
  renamed: { from: string; to: string; apart: number }[];
  /** Names both write for two different people. */
  split: string[];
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
  const out: Pairing = { same: new Map(), renamed: [], split: [], teams: new Map(), compared: 0, together: 0 };
  if (!fa.person || !fb.person) return out;
  const wa = waysOf(fa, true);
  const wb = waysOf(fb, true);
  const wide = Math.max(extentOf(fa), extentOf(fb), 1e-9);
  const la = fa.person.labels;
  const lb = fb.person.labels;
  const far = (a: Way | undefined, b: Way | undefined): { apart: number; n: number } => (a && b ? apartOf(fa, a, fb, b, fit) : { apart: NaN, n: 0 });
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

  // The same label, then the same name written differently, then letters a picture confuses.
  for (const key of [(s: string) => s, normName, foldLookalikes]) {
    const at = new Map<string, number[]>();
    la.forEach((l, p) => {
      if (!l || usedA.has(p) || mine(l, recorderA)) return;
      const k = key(l);
      const g = at.get(k);
      if (g) g.push(p);
      else at.set(k, [p]);
    });
    const twice = new Map<string, number>();
    lb.forEach((l, q) => l && !doneB.has(q) && twice.set(key(l), (twice.get(key(l)) ?? 0) + 1));
    for (let q = 1; q < lb.length; q++) {
      if (doneB.has(q) || !lb[q] || mine(lb[q], recorderB)) continue;
      const g = at.get(key(lb[q]));
      // A life each (`Name #id`) is told apart by the full label only; one name for several is no evidence.
      if (!g || g.length !== 1 || usedA.has(g[0]) || (key !== normName && key !== foldLookalikes ? false : (twice.get(key(lb[q])) ?? 0) > 1)) continue;
      if (tryPair(g[0], q)) {
        if (la[g[0]] !== lb[q]) out.renamed.push({ from: lb[q], to: la[g[0]], apart: far(wa.get(g[0]), wb.get(q)).apart });
      } else if (key(la[g[0]]) === key(lb[q])) out.split.push(lb[q]);
    }
  }

  // Under two names: in one place all along, and nobody else nearly as close.
  const freeA = [...wa.keys()].filter((p) => !usedA.has(p));
  const freeB = [...wb.keys()].filter((q) => !doneB.has(q) && wb.get(q)!.t.length >= ENOUGH);
  if (freeA.length && freeB.length && freeA.length * freeB.length <= 250_000) {
    const all: { p: number; q: number; d: number }[] = [];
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
      // Somebody who never moved is as close to anyone standing there.
      const moved = Math.hypot(bb[2] - bb[0], bb[3] - bb[1]) > near * 4;
      for (const p of freeA) {
        const s = sa.get(p)!;
        if (bb[0] > s[2] + near || bb[2] < s[0] - near || bb[1] > s[3] + near || bb[3] < s[1] - near) continue;
        const d = far(wa.get(p), b);
        if (d.n < ENOUGH || !(d.apart <= near)) continue;
        all.push({ p, q, d: moved ? d.apart : d.apart + near });
      }
    }
    all.sort((x, y) => x.d - y.d || x.p - y.p || x.q - y.q);
    for (const x of all) {
      if (usedA.has(x.p) || doneB.has(x.q) || x.d > near) continue;
      const rival = all.find((y) => y !== x && ((y.p === x.p && !doneB.has(y.q)) || (y.q === x.q && !usedA.has(y.p))));
      if (rival && rival.d < Math.max(x.d * 2, near * 0.1)) continue;
      take(x.p, x.q);
      out.compared++;
      out.together++;
      out.renamed.push({ from: lb[x.q], to: la[x.p], apart: x.d });
    }
  }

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
