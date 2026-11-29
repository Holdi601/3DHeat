/**
 * Every match's measures judged against every other player's: how unusual
 * each moment is (pLegit), how much it says (llr), and per player over all
 * their matches a likelihood in %.
 *
 * How honest the % is:
 * - The baseline is the loaded data itself (every other player; a match's own
 *   look histograms are left out of its own spot baseline). On a set of strong
 *   legit players (pro matches) that is the "normal" a detector needs.
 * - Per signal, a player's measures are tested together (the k-th most extreme of n against the others' spread);
 *   where 50 or more players have the signal, the players' spread calibrates it: a player's p is turned into a z,
 *   and every z is divided by how much further out the most unusual tenth of players starts than z = 1.28 - the
 *   measures of one player are not as independent as the test assumes.
 * - A p-value is turned into evidence by the most it can be worth (Sellke, Bayarri and Berger 2001: a
 *   likelihood ratio of at most 1 / (-e p ln p) for p < 1/e; p = 0.01 is worth at most 8 to 1), scaled by the
 *   signal's power; each signal adds that up to its cap, each family up to its cap, less log10(number of
 *   signals) for having looked at many.
 * - The % is a posterior: prior (how common help is, 1 % unless set) times that likelihood ratio. It is checked
 *   against the false alarms on clean data and simulated helpers (docs/suspicion.md) - not against real, known
 *   cheaters, of which there is no labelled set.
 */

import type { MatchResult } from './analyse';
import { signalById } from './registry';
import { BINS, lookShare } from './signals/info';
import type { Family, Observation, PlayerVerdict, Situation } from './types';

export const DEFAULT_PRIOR = 0.01;
/** At most this much from one family (aim, info...), log10. */
const FAMILY_CAP: Record<Family, number> = { aim: 4, info: 4, recoil: 2, movement: 4, state: 3, stats: 1.5, ballistics: 4 };
/** Players needed for the empirical comparison between players. */
const EMPIRICAL_MIN = 50;
/** Spot shares are not trusted from fewer looks than this. */
const SPOT_MIN = 20;

export interface ScoreOptions {
  prior?: number;
}

/**
 * How much wider the players' spread is than the test assumes, per signal, as measured on 165 pro matches (327
 * players, 2026-11-29; docs/suspicion.md): used where fewer than 50 players are checked together and the data cannot
 * tell itself.
 */
export const DEFAULT_PHI: Record<string, number> = { attention: 10.4, reaction: 3.4, turn: 3.2, firstshot: 4.8, hs: 2.4, spraysame: 2.1, prenade: 1.5, prefire: 1.3, bhop: 1.3, wallhit: 1.1 };

/** A match "stands out on its own" for a signal below this p. */
export const CROSS_ALPHA = 0.05;
/** Player-matches needed to measure how often a match stands out (else DEFAULT_CROSS_RATE). */
const CROSS_MIN = 200;
/** How much more (log10) the across-matches test may carry than the signal's own cap. */
const CROSS_EXTRA = 1.5;
/** Measured on 165 pro matches (docs/suspicion.md): how often a fair player's match stands out per signal, and the
 *  spread factor of the across-matches test. Used where the loaded data is too small to tell. */
export const DEFAULT_CROSS_RATE: Record<string, number> = { flick: 0.042, smooth: 0.051, follow: 0.036, silent: 0.058, nomouse: 0.062, recoil: 0.043, strafe: 0.053, backtrack: 0.036, spraysame: 0.121, trigger: 0.051, next: 0.1, reaction: 0.087, lock: 0.1, wallhit: 0.032, turn: 0.087, prenade: 0.024, hs: 0.058, firstshot: 0.121, attention: 0.297, prefire: 0.1, bhop: 0.1 };
export const DEFAULT_CROSS_PHI: Record<string, number> = {};

export interface Scored {
  players: PlayerVerdict[];
  /** Per signal: measures, players with any, and the baseline's middle value (for the "why" texts). */
  signals: Record<string, { n: number; players: number; median: number; p10: number; p90: number }>;
  matches: number;
  /** Per signal, the spread factor used (measured from the data, or DEFAULT_PHI where too few players). */
  phi: Record<string, number>;
  /** Per signal: how often a player's match stands out on its own (p < CROSS_ALPHA), and the across-matches
   *  spread factor - measured from the data, or the pro calibration where too few. */
  crossRate?: Record<string, number>;
  crossPhi?: Record<string, number>;
}

// ---------------------------------------------------------------- statistics

/** The most evidence (log10 likelihood ratio) a p-value can carry: -log10(-e p ln p) for p < 1/e, else 0. */
export function evidenceOf(p: number): number {
  const q = Math.max(p, 1e-12);
  if (q >= 1 / Math.E) return 0;
  return -Math.log10(-Math.E * q * Math.log(q));
}

/** A signal's evidence from its p: the bound above, scaled by its power, within its cap. */
function llrOf(p: number, power: number, cap: number): number {
  return Math.min(cap, Math.max(0, evidenceOf(p) + Math.log10(Math.max(power, 1e-3))));
}

function logChoose(n: number, k: number): number {
  return lgamma(n + 1) - lgamma(k + 1) - lgamma(n - k + 1);
}

/** log Gamma (Lanczos). */
function lgamma(x: number): number {
  const g = 7;
  const c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - lgamma(1 - x);
  x -= 1;
  let a = c[0];
  const t = x + g + 0.5;
  for (let i = 1; i < g + 2; i++) a += c[i] / (x + i);
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}

/** P(X >= k), X ~ Binomial(n, p). */
export function binomTail(k: number, n: number, p: number): number {
  if (k <= 0) return 1;
  if (k > n) return 0;
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  let sum = 0;
  const lp = Math.log(p);
  const lq = Math.log1p(-p);
  let first = -Infinity;
  for (let j = k; j <= n; j++) {
    const l = logChoose(n, j) + j * lp + (n - j) * lq;
    if (j === k) first = l;
    sum += Math.exp(l - first);
    if (j > k + 5 && Math.exp(l - first) < 1e-12) break;
  }
  return Math.min(1, Math.exp(first) * sum);
}

/** Upper tail of the standard normal. */
export function normalTail(z: number): number {
  // Abramowitz-Stegun 7.1.26 on erfc.
  const x = z / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429)))) * Math.exp(-x * x);
  return x >= 0 ? 0.5 * y : 1 - 0.5 * y;
}

/** z with an upper tail of p (Acklam's rational approximation; |error| < 1.2e-9). */
export function probit(p: number): number {
  // The inverse CDF at p itself (accurate far into the tail), negated: the z with an upper tail of p.
  return -inverseCdf(Math.min(1 - 1e-16, Math.max(1e-300, p)));
}

function inverseCdf(q0: number): number {
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const lo = 0.02425;
  if (q0 < lo) {
    const q = Math.sqrt(-2 * Math.log(q0));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (q0 > 1 - lo) {
    const q = Math.sqrt(-2 * Math.log(1 - q0));
    return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  const q = q0 - 0.5;
  const r = q * q;
  return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

/** Count of values <= v in a sorted array. */
function countLE(a: Float64Array, v: number): number {
  let lo = 0;
  let hi = a.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (a[mid] <= v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function countGE(a: Float64Array, v: number): number {
  let lo = 0;
  let hi = a.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (a[mid] < v) lo = mid + 1;
    else hi = mid;
  }
  return a.length - lo;
}

function quantile(a: Float64Array, q: number): number {
  if (!a.length) return NaN;
  return a[Math.min(a.length - 1, Math.max(0, Math.round(q * (a.length - 1))))];
}

// ---------------------------------------------------------------- the scorer

interface PlayerAcc {
  key: string;
  name: string;
  matches: Set<string>;
  /** Per signal: the player's own values (for value signals), counts (rate), p list (self / spot picks). */
  values: Map<string, number[]>;
  n: Map<string, number>;
  k: Map<string, number>;
  picks: Map<string, Situation[]>;
  /** Attention: expected looks, observed, variance. */
  att: { e: number; h: number; v: number };
  /** The same per match, for the test across matches: value lists, rate counts, attention totals. */
  vm: Map<string, Map<string, number[]>>;
  rm: Map<string, Map<string, [number, number]>>;
  am: Map<string, { e: number; h: number; v: number }>;
  attZ?: number;
}

export function scoreAll(results: MatchResult[], opts: ScoreOptions = {}): Scored {
  const prior = opts.prior ?? DEFAULT_PRIOR;
  const accs = new Map<string, PlayerAcc>();
  const acc = (key: string, name: string): PlayerAcc => {
    let a = accs.get(key);
    if (!a) accs.set(key, (a = { key, name, matches: new Set(), values: new Map(), n: new Map(), k: new Map(), picks: new Map(), att: { e: 0, h: 0, v: 0 }, vm: new Map(), rm: new Map(), am: new Map() }));
    return a;
  };

  // Spot histograms per map, all matches together; each match's own taken out when it is judged.
  const maps = new Map<string, Map<number, Float64Array>>();
  for (const r of results) {
    let mp = maps.get(r.map);
    if (!mp) maps.set(r.map, (mp = new Map()));
    r.spots.cells.forEach((c, i) => {
      let h = mp!.get(c);
      if (!h) mp!.set(c, (h = new Float64Array(BINS)));
      for (let b = 0; b < BINS; b++) h[b] += r.spots.hist[i * BINS + b];
    });
  }
  const shareFor = (r: MatchResult, own: Map<number, number>, cell: number, bin: number): number => {
    const all = maps.get(r.map)?.get(cell);
    if (!all) return NaN;
    const mine = own.get(cell);
    const h = new Uint32Array(BINS);
    for (let b = 0; b < BINS; b++) h[b] = Math.max(0, all[b] - (mine !== undefined ? r.spots.hist[mine * BINS + b] : 0));
    const { share, total } = lookShare(h, bin);
    return total >= SPOT_MIN ? share : NaN;
  };

  // Looks at hidden enemies per map spot and direction: how often players there looked at a hidden enemy in that
  // direction when one was there (counts, all matches; a match's own are taken out when it is judged).
  const attMaps = new Map<string, Map<number, [number, number]>>();
  const attKey = (cell: number, bin: number) => cell * 64 + bin;
  const ownAtt = (r: MatchResult) => {
    const m = new Map<number, [number, number]>();
    const a = r.attention;
    for (let i = 0; i < a.player.length; i++) {
      const k = attKey(a.cell[i], a.bin[i]);
      const c = m.get(k) ?? [0, 0];
      c[0]++;
      c[1] += a.hit[i];
      m.set(k, c);
    }
    return m;
  };
  const ownAttOf = new Map<MatchResult, Map<number, [number, number]>>();
  for (const r of results) {
    const own = ownAtt(r);
    ownAttOf.set(r, own);
    let mp = attMaps.get(r.map);
    if (!mp) attMaps.set(r.map, (mp = new Map()));
    for (const [k, [n, h]] of own) {
      const c = mp.get(k) ?? [0, 0];
      c[0] += n;
      c[1] += h;
      mp.set(k, c);
    }
  }
  const mapRate = new Map<string, [number, number]>();
  for (const [map, mp] of attMaps) {
    let n = 0;
    let h = 0;
    for (const [a, b] of mp.values()) {
      n += a;
      h += b;
    }
    mapRate.set(map, [n, h]);
  }
  const ownTotal = new Map<MatchResult, [number, number]>();
  /** The chance a player at this spot looks at a hidden enemy in this direction, from the other matches. */
  const hiddenLook = (r: MatchResult, cell: number, bin: number): number => {
    const own = ownAttOf.get(r)!;
    const all = attMaps.get(r.map);
    const [mn, mh] = mapRate.get(r.map) ?? [0, 0];
    let tot = ownTotal.get(r);
    if (!tot) {
      tot = [0, 0];
      for (const [a, b] of own.values()) {
        tot[0] += a;
        tot[1] += b;
      }
      ownTotal.set(r, tot);
    }
    const [ownN, ownH] = tot;
    // What is normal at a spot needs other matches of the map: at least two matches' worth of looks besides this
    // one's, or the moment is not judged (a single match alone says nothing about where players usually look).
    if (mn - ownN < 2 * Math.max(ownN, 500)) return NaN;
    const base = (mh - ownH + 1) / (mn - ownN + 20);
    // The cell over every direction, then the direction, each pulled toward the level above it.
    let cn = 0;
    let ch = 0;
    for (let b = 0; b < BINS; b++) {
      const k = attKey(cell, b);
      const c = all?.get(k);
      const o = own.get(k);
      cn += (c?.[0] ?? 0) - (o?.[0] ?? 0);
      ch += (c?.[1] ?? 0) - (o?.[1] ?? 0);
    }
    const cellRate = (ch + 10 * base) / (cn + 10);
    let bn = 0;
    let bh = 0;
    for (const d of [-1, 0, 1]) {
      const k = attKey(cell, (bin + d + BINS) % BINS);
      const c = all?.get(k);
      const o = own.get(k);
      bn += (c?.[0] ?? 0) - (o?.[0] ?? 0);
      bh += (c?.[1] ?? 0) - (o?.[1] ?? 0);
    }
    return Math.min(0.95, Math.max(0.002, (bh + 10 * cellRate) / (bn + 10)));
  };

  // Global value arrays per signal (value signals).
  const global = new Map<string, number[]>();
  const rateTotals = new Map<string, { n: number; k: number }>();
  for (const r of results) {
    const own = new Map<number, number>();
    r.spots.cells.forEach((c, i) => own.set(c, i));
    const keys = r.players.map((p) => p.key);
    for (const p of r.players) acc(p.key, p.name).matches.add(r.match);
    for (const b of r.blocks) {
      const sig = signalById(b.id);
      if (!sig) continue;
      const kind = sig.judge.kind;
      if (kind === 'value') {
        let g = global.get(b.id);
        if (!g) global.set(b.id, (g = []));
        for (let i = 0; i < b.value.length; i++) {
          const v = b.value[i];
          if (!Number.isFinite(v)) continue;
          g.push(v);
          const a = acc(keys[b.player[i]], r.players[b.player[i]].name);
          let vs = a.values.get(b.id);
          if (!vs) a.values.set(b.id, (vs = []));
          vs.push(v);
          let pm = a.vm.get(b.id);
          if (!pm) a.vm.set(b.id, (pm = new Map()));
          let ms = pm.get(r.match);
          if (!ms) pm.set(r.match, (ms = []));
          ms.push(v);
        }
      } else if (kind === 'rate') {
        let tot = rateTotals.get(b.id);
        if (!tot) rateTotals.set(b.id, (tot = { n: 0, k: 0 }));
        for (let i = 0; i < b.value.length; i++) {
          const a = acc(keys[b.player[i]], r.players[b.player[i]].name);
          a.n.set(b.id, (a.n.get(b.id) ?? 0) + 1);
          tot.n++;
          let pm = a.rm.get(b.id);
          if (!pm) a.rm.set(b.id, (pm = new Map()));
          let c = pm.get(r.match);
          if (!c) pm.set(r.match, (c = [0, 0]));
          c[0]++;
          if (b.value[i] > 0.5) {
            a.k.set(b.id, (a.k.get(b.id) ?? 0) + 1);
            tot.k++;
            c[1]++;
          }
        }
      }
      // The moments kept, as situations (pLegit filled below).
      for (const o of b.picks) {
        const a = acc(keys[o.player], r.players[o.player].name);
        let ps = a.picks.get(b.id);
        if (!ps) a.picks.set(b.id, (ps = []));
        const s: Situation = { ...o, match: r.match, family: sig.family, pLegit: o.p ?? NaN, llr: 0 };
        if (kind === 'spot') {
          // A run of looks: each second of it at the spot's share; a prefire: the share at its spot.
          if (b.id === 'attention') {
            const cells = String(o.facts?.cells ?? '').split(',').map(Number);
            const bins = String(o.facts?.bins ?? '').split(',').map(Number);
            let logp = 0;
            let used = 0;
            let mean = 0;
            for (let k = 0; k < cells.length; k += 2) {
              const q = hiddenLook(r, cells[k], bins[k]);
              if (!Number.isFinite(q)) continue;
              logp += Math.log10(Math.max(q, 0.01));
              mean += q;
              used++;
            }
            if (!used) continue;
            s.value = mean / used;
            // One look's share: holding a look is what players do, so a longer one is not counted as many.
            s.pLegit = Math.max(mean / used, 0.005);
            void logp;
            s.facts = { ...o.facts, cells: '', bins: '', share: Math.round((mean / used) * 100) };
          } else {
            const q = shareFor(r, own, o.cell ?? -1, Number(o.facts?.bin ?? 0));
            if (!Number.isFinite(q)) continue;
            s.value = q;
            s.pLegit = Math.max(q, 0.005);
            s.facts = { ...o.facts, share: Math.round(q * 100) };
          }
        }
        ps.push(s);
      }
    }
    // Attention totals: every moment with a hidden, unknown enemy near, against how often others at that spot
    // looked at a hidden enemy in that direction.
    const at = r.attention;
    for (let i = 0; i < at.player.length; i++) {
      const q = hiddenLook(r, at.cell[i], at.bin[i]);
      if (!Number.isFinite(q)) continue;
      const a = acc(keys[at.player[i]], r.players[at.player[i]].name);
      a.att.e += q;
      a.att.v += q * (1 - q);
      a.att.h += at.hit[i];
      let am = a.am.get(r.match);
      if (!am) a.am.set(r.match, (am = { e: 0, h: 0, v: 0 }));
      am.e += q;
      am.v += q * (1 - q);
      am.h += at.hit[i];
    }
  }

  const sorted = new Map<string, Float64Array>();
  for (const [id, g] of global) sorted.set(id, Float64Array.from(g).sort());

  // Per player and signal: the analytic p of their measures together; every pick's own p.
  const pana = new Map<string, Map<string, number>>();
  /** Per player and signal: the p of each match on its own (the same tests, one match's measures). */
  const perMatch = new Map<string, Map<string, number[]>>();
  const signalIds = new Set<string>();
  const players = [...accs.values()];
  const perMatchOf = (key: string) => {
    let m = perMatch.get(key);
    if (!m) perMatch.set(key, (m = new Map()));
    return m;
  };
  for (const a of accs.values()) {
    const ps = new Map<string, number>();
    pana.set(a.key, ps);
    for (const [id, vs] of a.values) {
      const sig = signalById(id)!;
      const all = sorted.get(id)!;
      const mine = Float64Array.from(vs).sort();
      const others = all.length - mine.length;
      if (others < (sig.judge.minBaseline ?? 0) && sig.judge.hardLimit === undefined) continue;
      const low = sig.judge.tail === 'low';
      const pOf = (v: number) => {
        const cAll = low ? countLE(all, v) : countGE(all, v);
        const cMine = low ? countLE(mine, v) : countGE(mine, v);
        let p = others >= (sig.judge.minBaseline ?? 0) ? (cAll - cMine + 1) / (others + 1) : 1;
        if (sig.judge.hardLimit !== undefined && (low ? v <= sig.judge.hardLimit : v >= sig.judge.hardLimit)) p = Math.min(p, 1e-3);
        return p;
      };
      const kOfN = (vals: ArrayLike<number>) => {
        const ext = Array.from(vals).sort((x, y) => (low ? x - y : y - x));
        const K = Math.min(5, ext.length);
        let best = 1;
        for (let k = 1; k <= K; k++) best = Math.min(best, binomTail(k, ext.length, pOf(ext[k - 1])) * K);
        return best;
      };
      ps.set(id, kOfN(mine));
      const ms = a.vm.get(id);
      if (ms && ms.size > 1) perMatchOf(a.key).set(id, [...ms.values()].map(kOfN));
      signalIds.add(id);
      for (const s of a.picks.get(id) ?? []) s.pLegit = pOf(s.value);
    }
    for (const [id, n] of a.n) {
      const tot = rateTotals.get(id)!;
      const k = a.k.get(id) ?? 0;
      const others = tot.n - n;
      const sig = signalById(id)!;
      if (others < (sig.judge.minBaseline ?? 0)) continue;
      const r0 = Math.max(1e-6, (tot.k - k + 0.5) / (others + 1));
      ps.set(id, binomTail(k, n, r0));
      const ms = a.rm.get(id);
      if (ms && ms.size > 1) perMatchOf(a.key).set(id, [...ms.values()].map(([mn, mk]) => binomTail(mk, mn, r0)));
      signalIds.add(id);
      for (const s of a.picks.get(id) ?? []) s.pLegit = r0;
    }
    if (a.att.v > 0) {
      const z = (a.att.h - a.att.e) / Math.sqrt(a.att.v);
      a.attZ = z;
      const runs = a.picks.get('attention') ?? [];
      const bestRun = runs.reduce((m, s) => Math.min(m, s.pLegit), 1);
      ps.set('attention', Math.min(normalTail(z), Math.min(1, bestRun * Math.max(1, runs.length))));
      signalIds.add('attention');
      if (a.am.size > 1) perMatchOf(a.key).set('attention', [...a.am.values()].filter((x) => x.v > 0).map((x) => normalTail((x.h - x.e) / Math.sqrt(x.v))));
    }
    for (const id of ['prefire', 'speed', 'teleport', 'rof', 'damage', 'angles']) {
      const list = a.picks.get(id);
      if (!list?.length) continue;
      const pmin = list.reduce((m, s) => Math.min(m, Number.isFinite(s.pLegit) ? s.pLegit : 1), 1);
      ps.set(id, Math.min(1, pmin * (id === 'prefire' ? list.length : 1)));
      signalIds.add(id);
    }
    // Signals other games add (B2): self-evident p's.
    for (const [id, list] of a.picks) {
      if (ps.has(id)) continue;
      const sig = signalById(id);
      if (sig?.judge.kind !== 'self') continue;
      const pmin = list.reduce((m, s) => Math.min(m, Number.isFinite(s.pLegit) ? s.pLegit : 1), 1);
      ps.set(id, pmin);
      signalIds.add(id);
    }
  }

  // Across matches: in how many of a player's matches a signal stood out on its own (p < CROSS_ALPHA), against how
  // often any player's match does (from the data where enough player-matches are checked, else the pro
  // calibration). A helper switched on in every match stands out match after match; a lucky day does not repeat.
  // Matches are far more independent of one another than the moments of one match, so this test may carry more
  // evidence (its cap is the signal's cap plus CROSS_EXTRA).
  const cross = new Map<string, Map<string, { p: number; k: number; m: number }>>();
  const crossRate = new Map<string, number>();
  for (const id of signalIds) {
    let n = 0;
    let k = 0;
    for (const a of players) {
      const list = perMatch.get(a.key)?.get(id);
      if (!list) continue;
      n += list.length;
      for (const p of list) if (p < CROSS_ALPHA) k++;
    }
    const q = n >= CROSS_MIN ? Math.max(CROSS_ALPHA * 0.2, (k + 1) / (n + 2)) : DEFAULT_CROSS_RATE[id] ?? CROSS_ALPHA * 2;
    crossRate.set(id, q);
    for (const a of players) {
      const list = perMatch.get(a.key)?.get(id);
      if (!list) continue;
      const ku = list.filter((p) => p < CROSS_ALPHA).length;
      let c = cross.get(a.key);
      if (!c) cross.set(a.key, (c = new Map()));
      c.set(id, { p: ku >= 2 ? binomTail(ku, list.length, q) : 1, k: ku, m: list.length });
    }
  }
  // The same spread correction between players as for the pooled test, where enough players have two or more
  // matches: the most unusual tenth should start at z = 1.28.
  const crossPhi = new Map<string, number>();
  for (const id of signalIds) {
    const ps = players.map((a) => cross.get(a.key)?.get(id)?.p).filter((p): p is number => p !== undefined).sort((x, y) => x - y);
    if (ps.length - 1 < EMPIRICAL_MIN) {
      if (DEFAULT_CROSS_PHI[id]) crossPhi.set(id, DEFAULT_CROSS_PHI[id]);
      continue;
    }
    // Most players stand out in no or one match (p = 1): then nothing says the test is too wide.
    const z10 = probit(ps[Math.floor(ps.length * 0.1)]);
    crossPhi.set(id, z10 > 1.2816 ? (z10 / 1.2816) ** 2 : 1);
  }

  // Between players: never more unusual than the share of other players at least as unusual.
  const pfinal = new Map<string, Map<string, number>>();
  // Per signal, how much wider the players' spread is than the test assumes (moments of one player hang together):
  // the tenth of players most unusual should start at z = 1.28; where they start further out, every z is divided
  // by that ratio.
  const phi = new Map<string, number>();
  for (const id of signalIds) {
    if (signalById(id)?.judge.kind === 'self') continue;
    const ps = players.map((a) => pana.get(a.key)!.get(id)).filter((p): p is number => p !== undefined).sort((x, y) => x - y);
    if (ps.length - 1 < EMPIRICAL_MIN) {
      if (DEFAULT_PHI[id]) phi.set(id, DEFAULT_PHI[id]);
      continue;
    }
    const z10 = probit(ps[Math.floor(ps.length * 0.1)]);
    phi.set(id, z10 > 1.2816 ? (z10 / 1.2816) ** 2 : 1);
  }
  for (const id of signalIds) {
    for (const a of players) {
      const p = pana.get(a.key)!.get(id);
      if (p === undefined) continue;
      let f = p;
      if (phi.has(id)) f = normalTail(probit(p) / Math.sqrt(phi.get(id)!));
      let m = pfinal.get(a.key);
      if (!m) pfinal.set(a.key, (m = new Map()));
      m.set(id, f);
    }
  }

  const nSignals = Math.max(1, signalIds.size);
  const verdicts: PlayerVerdict[] = players.map((a) => {
    const ps = pfinal.get(a.key) ?? new Map<string, number>();
    const fam = new Map<Family, number>();
    const signals: PlayerVerdict['signals'] = {};
    for (const [id, p] of ps) {
      const sig = signalById(id);
      if (!sig) continue;
      let llr = llrOf(p, sig.judge.power, sig.judge.cap);
      const c = cross.get(a.key)?.get(id);
      let pc = 1;
      if (c && c.k >= 2) {
        pc = crossPhi.has(id) ? normalTail(probit(c.p) / Math.sqrt(crossPhi.get(id)!)) : c.p;
        // Two tests looked at, the better one taken.
        llr = Math.max(llr, llrOf(Math.min(1, 2 * pc), sig.judge.power, sig.judge.cap + CROSS_EXTRA));
      }
      fam.set(sig.family, (fam.get(sig.family) ?? 0) + llr);
      const picks = a.picks.get(id) ?? [];
      signals[id] = { n: a.values.get(id)?.length ?? a.n.get(id) ?? picks.length, unusual: picks.filter((s) => s.pLegit < 0.01).length, llr, p, ...(c ? { matchesUnusual: c.k, matchesWith: c.m, pCross: pc } : {}) };
    }
    let llr = -Math.log10(nSignals);
    for (const [f, v] of fam) llr += Math.min(FAMILY_CAP[f], v);
    llr = Math.max(0, llr);
    const odds = (prior / (1 - prior)) * Math.pow(10, llr);
    // The moments to look at: each one's p for the chances the player had at it (a one-in-a-thousand moment among
    // a thousand of theirs is no surprise), and first those of the signals that stood out for the player.
    const top: Situation[] = [];
    const rank = new Map<Situation, number>();
    for (const [id, list] of a.picks) {
      const sig = signalById(id);
      if (!sig) continue;
      const chances = sig.judge.kind === 'self' ? 1 : Math.max(1, a.values.get(id)?.length ?? a.n.get(id) ?? list.length);
      const standing = signals[id]?.llr ?? 0;
      for (const s of list) {
        if (!Number.isFinite(s.pLegit)) continue;
        s.pLegit = Math.min(1, s.pLegit * (sig.judge.kind === 'value' || sig.judge.kind === 'spot' ? chances : 1));
        s.llr = llrOf(s.pLegit, sig.judge.power, sig.judge.cap);
        if (s.llr <= 0.05) continue;
        top.push(s);
        rank.set(s, s.llr + 2 * standing);
      }
    }
    top.sort((x, y) => rank.get(y)! - rank.get(x)!);
    if (a.attZ !== undefined && signals.attention) Object.assign(signals.attention, { z: Math.round(a.attZ * 10) / 10, looks: a.att.h, expected: Math.round(a.att.e) });
    return { key: a.key, name: a.name, matches: [...a.matches], likelihood: odds / (1 + odds), llr, signals, top: top.slice(0, 40) };
  });
  verdicts.sort((x, y) => y.likelihood - x.likelihood || y.llr - x.llr);

  const sigSummary: Scored['signals'] = {};
  for (const [id, a] of sorted) {
    sigSummary[id] = { n: a.length, players: players.filter((p) => p.values.has(id)).length, median: quantile(a, 0.5), p10: quantile(a, 0.1), p90: quantile(a, 0.9) };
  }
  for (const [id, t] of rateTotals) sigSummary[id] = { n: t.n, players: players.filter((p) => p.n.has(id)).length, median: t.n ? t.k / t.n : NaN, p10: NaN, p90: NaN };
  return { players: verdicts, signals: sigSummary, matches: results.length, phi: Object.fromEntries(phi), crossRate: Object.fromEntries(crossRate), crossPhi: Object.fromEntries(crossPhi) };
}

export type { Observation };
