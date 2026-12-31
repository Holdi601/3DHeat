/**
 * Every match's measures judged against every other player's: how unusual
 * each moment is (pLegit), how much it says (llr), and per player over all
 * their matches a likelihood in %.
 *
 * Each game is judged on its own: a tank's turret says nothing about a rifleman's hand.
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
 * - Its range says how much it hangs on which moments happened to be recorded: the player's moments, shares and
 *   matches are drawn again many times (a bootstrap), and the middle 80 % of the answers is the range. It does not
 *   cover what the signals themselves get wrong.
 * - Checked alone, one match has nine other players to compare with. Then matches checked before
 *   (`ScoreOptions.baseline`) and the measured spread of fair play (`fair.ts`) stand in for the missing players.
 */

import type { MatchResult } from './analyse';
import { FAIR, type FairSignal } from './fair';
import { withoutFaults, type Fault } from './faults';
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
  /** Matches to compare with only (checked before): their players are not judged. */
  baseline?: MatchResult[];
  /** Leave the measured spread of fair play out (for measuring with and without it). */
  noFair?: boolean;
}

/** Moments shown at least for a share that stands out, and for any other measure that does. */
const SHARE_MOMENTS = 8;
const MOMENTS = 3;
/** Players whose range is worked out: the ones at the top of the list. */
const RANGED = 120;
/** Moments of others from which on they, not a signal's hard limit, say how rare a measure is. */
const LIMIT_KNOWN = 1000;
/** Draws for the range. */
const DRAWS = 60;
/** Values the measured spread of fair play stands for, at most, per signal. */
const FAIR_VALUES = 4000;

/**
 * How much wider the players' spread is than the test assumes, per signal, as measured on 325 pro matches (471
 * players, 2026-12-31; docs/suspicion.md): used where fewer than 50 players are checked together and the data cannot
 * tell itself.
 */
export const DEFAULT_PHI: Record<string, number> = { smooth: 1.1, silent: 1.1, spraysame: 1.9, pull: 1.1, firstshot: 1.2, attention: 1.2, prefire: 1.1, bhop: 1.4 };

/** A match "stands out on its own" for a signal below this p. */
export const CROSS_ALPHA = 0.05;
/** Player-matches needed to measure how often a match stands out (else DEFAULT_CROSS_RATE). */
const CROSS_MIN = 200;
/** How much more (log10) the across-matches test may carry than the signal's own cap. */
const CROSS_EXTRA = 1.5;
/** Measured on 325 pro matches (docs/suspicion.md): how often a fair player's match stands out per signal. Used where
 *  the loaded data is too small to tell. */
export const DEFAULT_CROSS_RATE: Record<string, number> = { flick: 0.041, trigger: 0.047, smooth: 0.051, next: 0.06, follow: 0.036, silent: 0.056, nomouse: 0.052, recoil: 0.043, strafe: 0.052, backtrack: 0.031, spraysame: 0.119, wallhit: 0.017, turn: 0.086, enter: 0.033, nexthidden: 0.015, pull: 0.094, prenade: 0.024, hs: 0.056, firstshot: 0.115, attention: 0.074, prefire: 0.1, reaction: 0.043, bhop: 0.1, lock: 0.041 };
/**
 * How alike the matches of one fair player are, per signal, from the same matches (0: no more alike than two players',
 * 1: all the same). A hand, a mouse and a role stay the same from match to match, so for some signals a few fair
 * players stand out again and again. Never taken lower than this, however few such players the loaded data has.
 */
export const DEFAULT_CROSS_ALIKE: Record<string, number> = { smooth: 0.043, next: 0.156, follow: 0.041, silent: 0.053, nomouse: 0.131, strafe: 0.008, backtrack: 0.024, spraysame: 0.082, turn: 0.017, enter: 0.038, pull: 0.163, prenade: 0.009, hs: 0.085, firstshot: 0.193, attention: 0.024 };
/**
 * The same for the moments of one player, for shares: everybody has their own way of aiming and playing, so with
 * thousands of moments the smallest difference from the others is no longer chance, and still nothing strange. With
 * this, how far a player's share lies from the others' counts, not how many moments there were.
 */
export const DEFAULT_ALIKE: Record<string, number> = { turn: 0.002, enter: 0.0022, pull: 0.0129, prenade: 0.0251, hs: 0.0307, firstshot: 0.0172 };
/** Looking at hidden enemies: how far fair players' habits lie apart (squared share), over all their looks and in one match. */
export const DEFAULT_HABIT = { player: 0.004, match: 0.011 };
/** Players left out, at the top, when the loaded data tells the likeness: helped ones would hide themselves. */
const ALIKE_TRIM = 0.03;

export interface Scored {
  players: PlayerVerdict[];
  /** Per signal: measures, players with any, and the baseline's middle value (for the "why" texts). */
  signals: Record<string, { n: number; players: number; median: number; p10: number; p90: number }>;
  matches: number;
  /** Per signal, the spread factor used (measured from the data, or DEFAULT_PHI where too few players). */
  phi: Record<string, number>;
  /** Per signal: how often a player's match stands out on its own (p < CROSS_ALPHA), how alike one player's matches
   *  are as used, and as the data alone has it with nobody left out. */
  crossRate?: Record<string, number>;
  crossAlike?: Record<string, number>;
  crossAlikeAll?: Record<string, number>;
  /** The likeness of one player's moments per share, and the habits of looking: from the data, nobody left out. */
  alikeAll?: Record<string, number>;
  habitAll?: { player: number; match: number };
  /** Signals left out of a match because they stood out for most of its players: the recording, not a player. */
  faults: Fault[];
  /** Players and matches compared with besides the checked ones. */
  compared: { players: number; matches: number };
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

/** P(X >= k) of n matches that stand out at rate q, where one player's matches are alike (beta-binomial; `alike` is
 *  the correlation between two of them, 0 = binomial). */
export function alikeTail(k: number, n: number, q: number, alike: number): number {
  if (alike <= 1e-6 || k <= 0 || k > n || q <= 0 || q >= 1) return binomTail(k, n, q);
  const c = 1 / Math.min(alike, 0.999) - 1;
  const a = q * c;
  const b = (1 - q) * c;
  const beta = (x: number, y: number) => lgamma(x) + lgamma(y) - lgamma(x + y);
  // The first term as it is, each next one from the one before; relative to the first, which can be tiny.
  const first = logChoose(n, k) + beta(k + a, n - k + b) - beta(a, b);
  let term = 1;
  let sum = 1;
  for (let j = k; j < n; j++) {
    term *= ((n - j) / (j + 1)) * ((j + a) / (n - j - 1 + b));
    sum += term;
    if (term < 1e-12 * sum) break;
  }
  return Math.min(1, Math.exp(first + Math.log(sum)));
}

/** How alike one player's chances are (matches, or moments), from everybody's counts (k of m, at rate q): what the
 *  counts vary more than chance has them vary. Players with `even` chances or more all weigh the same. The `trim`
 *  share of players furthest out is left out. */
export function alikeOf(counts: readonly { k: number; m: number }[], q: number, trim = 0, even = 10): number {
  if (!(q > 0 && q < 1)) return 0;
  const far = counts.filter((c) => c.m > 1).map((c) => ({ m: c.m, over: (c.k - c.m * q) ** 2 / (q * (1 - q) * c.m) - 1 })).sort((x, y) => y.over - x.over);
  let over = 0;
  let pairs = 0;
  for (const c of far.slice(Math.ceil(far.length * trim))) {
    const w = 1 / Math.max(c.m - 1, even);
    over += w * c.over;
    pairs += w * (c.m - 1);
  }
  return pairs ? Math.min(0.9, Math.max(0, over / pairs)) : 0;
}

/** How far players' own habits lie apart, as a share of what is expected of them (squared): from what was seen (h),
 *  expected (e) and chance's own variance (v). */
export function habitOf(seen: readonly { h: number; e: number; v: number }[], trim = 0): number {
  const all = seen.filter((x) => x.e >= 5).map((x) => ((x.h - x.e) ** 2 - x.v) / x.e ** 2).sort((x, y) => y - x);
  const far = all.slice(Math.ceil(all.length * trim));
  return far.length ? Math.max(0, far.reduce((n, x) => n + x, 0) / far.length) : 0;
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

/** Random numbers that are the same for the same player (xorshift from the key). */
function rng(key: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  h |= 1;
  return () => {
    h ^= h << 13;
    h ^= h >>> 17;
    h ^= h << 5;
    return (h >>> 0) / 4294967296;
  };
}

/** How often one of many moments turns up when they are drawn again. */
function poisson1(rand: () => number): number {
  let k = 0;
  for (let p = rand(); p > 0.36787944117144233 && k < 6; p *= rand()) k++;
  return k;
}

function normalDraw(rand: () => number): number {
  return Math.sqrt(-2 * Math.log(rand() + 1e-12)) * Math.cos(2 * Math.PI * rand());
}

function binomialDraw(rand: () => number, n: number, p: number): number {
  if (n > 60 && n * p > 15 && n * (1 - p) > 15) return Math.max(0, Math.min(n, Math.round(n * p + normalDraw(rand) * Math.sqrt(n * p * (1 - p)))));
  let k = 0;
  for (let i = 0; i < n; i++) if (rand() < p) k++;
  return k;
}

function quantile(a: Float64Array, q: number): number {
  if (!a.length) return NaN;
  return a[Math.min(a.length - 1, Math.max(0, Math.round(q * (a.length - 1))))];
}

/** p of a player's measures together: the k-th most extreme of n against the others' spread, k = 1..5. `ps` is each
 *  measure's own p, the most extreme first (only the first five are read). */
function together(ps: number[], n: number): number {
  const K = Math.min(5, n, ps.length);
  let best = 1;
  for (let k = 1; k <= K; k++) best = Math.min(best, binomTail(k, n, ps[k - 1]) * K);
  return best;
}

/** The spread of fair play as values, evenly spaced in probability between the measured points. */
export function fairValues(f: FairSignal): number[] {
  const q = f.q;
  if (!q?.length) return [];
  const n = Math.min(FAIR_VALUES, f.n);
  const at = FAIR_AT;
  const out = new Array<number>(n);
  let k = 1;
  for (let i = 0; i < n; i++) {
    const x = (i + 0.5) / n;
    while (k < at.length - 1 && at[k] < x) k++;
    out[i] = q[k - 1] + ((q[k] - q[k - 1]) * (x - at[k - 1])) / (at[k] - at[k - 1]);
  }
  return out;
}
/** The probabilities the points of `FairSignal.q` stand at. */
export const FAIR_AT = [0, 0.0005, 0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.95, 0.98, 0.99, 0.995, 0.998, 0.999, 0.9995, 1];

// ---------------------------------------------------------------- the scorer

interface PlayerAcc {
  key: string;
  name: string;
  /** From a match compared with only: not judged. */
  base: boolean;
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
  /** Per signal, for the range: the p of the most extreme moments and how many moments there were. */
  tail: Map<string, { ps: number[]; n: number }>;
  /** Per share: what it is tested against. */
  r0: Map<string, number>;
}

/** Judge every player of the checked matches, game by game. */
export function scoreAll(results: MatchResult[], opts: ScoreOptions = {}): Scored {
  const games = [...new Set(results.map((r) => r.game))];
  const parts = games.map((g) => scoreGame(g, results.filter((r) => r.game === g), (opts.baseline ?? []).filter((r) => r.game === g), opts));
  if (parts.length === 1) return parts[0];
  const all: Scored = { players: [], signals: {}, matches: results.length, phi: {}, crossRate: {}, crossAlike: {}, crossAlikeAll: {}, faults: [], compared: { players: 0, matches: 0 } };
  for (const p of parts) {
    all.players.push(...p.players);
    all.faults.push(...p.faults);
    Object.assign(all.signals, p.signals);
    Object.assign(all.phi, p.phi);
    all.compared.players += p.compared.players;
    all.compared.matches += p.compared.matches;
  }
  all.players.sort(byLikelihood);
  return all;
}

const byLikelihood = (x: PlayerVerdict, y: PlayerVerdict) => y.likelihood - x.likelihood || y.llr - x.llr;

function scoreGame(game: string, checked: MatchResult[], baseline: MatchResult[], opts: ScoreOptions): Scored {
  const names = new Set(checked.map((r) => r.match));
  const others = baseline.filter((r) => !names.has(r.match));
  const few = new Set([...checked, ...others].flatMap((r) => r.players.map((p) => p.key))).size < EMPIRICAL_MIN;
  const known = opts.noFair || !few ? undefined : FAIR[game];
  // What a recording gets wrong for most of its players is nobody's doing.
  const { results, faults } = withoutFaults([...checked, ...others], { values: (id) => (known?.[id] ? fairValues(known[id]) : []), share: (id) => known?.[id] });
  const isBase = new Set(results.slice(checked.length));
  const judged = new Set(checked.flatMap((r) => r.players.filter((p) => !p.bot).map((p) => p.key)));
  const prior = opts.prior ?? DEFAULT_PRIOR;
  const accs = new Map<string, PlayerAcc>();
  const acc = (key: string, name: string): PlayerAcc => {
    let a = accs.get(key);
    if (!a) accs.set(key, (a = { key, name, base: !judged.has(key), tail: new Map(), r0: new Map(), matches: new Set(), values: new Map(), n: new Map(), k: new Map(), picks: new Map(), att: { e: 0, h: 0, v: 0 }, vm: new Map(), rm: new Map(), am: new Map() }));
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
      if (r.players[a.player[i]].bot) continue;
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
  // The same over every direction of a spot.
  const overAll = (m: Map<number, [number, number]>) => {
    const out = new Map<number, [number, number]>();
    for (const [k, [n, h]] of m) {
      const cell = Math.floor(k / 64);
      const c = out.get(cell);
      if (c) {
        c[0] += n;
        c[1] += h;
      } else out.set(cell, [n, h]);
    }
    return out;
  };
  const cellsOf = new Map<string, Map<number, [number, number]>>();
  const ownCellsOf = new Map<MatchResult, Map<number, [number, number]>>();
  const mapRate = new Map<string, [number, number]>();
  for (const [map, mp] of attMaps) {
    cellsOf.set(map, overAll(mp));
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
    let ownCells = ownCellsOf.get(r);
    if (!ownCells) ownCellsOf.set(r, (ownCells = overAll(own)));
    const ca = cellsOf.get(r.map)?.get(cell);
    const co = ownCells.get(cell);
    const cn = (ca?.[0] ?? 0) - (co?.[0] ?? 0);
    const ch = (ca?.[1] ?? 0) - (co?.[1] ?? 0);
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
    // A judged player's own moments in the matches only compared with: neither theirs to answer for, nor "others'".
    // The game's own players are nobody to judge, and no measure of people.
    const base = isBase.has(r);
    const keys = r.players.map((p) => p.key);
    const skip = r.players.map((p) => !!p.bot || (base && judged.has(p.key)));
    r.players.forEach((p, k) => {
      if (!skip[k]) acc(p.key, p.name).matches.add(r.match);
    });
    for (const b of r.blocks) {
      const sig = signalById(b.id);
      if (!sig) continue;
      const kind = sig.judge.kind;
      if (kind === 'value') {
        let g = global.get(b.id);
        if (!g) global.set(b.id, (g = []));
        for (let i = 0; i < b.value.length; i++) {
          const v = b.value[i];
          if (!Number.isFinite(v) || skip[b.player[i]]) continue;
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
          if (skip[b.player[i]]) continue;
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
        if (skip[o.player]) continue;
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
    // (Matches only compared with give the spots' normal, not players' totals: those need every other match again.)
    const at = r.attention;
    for (let i = 0; !base && i < at.player.length; i++) {
      if (skip[at.player[i]]) continue;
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

  // Too few players for a spread of their own: the measured spread of fair play fills in.
  const fair = opts.noFair || accs.size >= EMPIRICAL_MIN ? undefined : FAIR[game];
  if (fair) {
    for (const [id, f] of Object.entries(fair)) {
      if (f.q) {
        const g = global.get(id);
        if (g) g.push(...fairValues(f));
      } else if (f.k !== undefined) {
        const tot = rateTotals.get(id);
        if (tot) {
          tot.n += f.n;
          tot.k += f.k;
        }
      }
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
  const enoughPlayers = players.length > EMPIRICAL_MIN;
  const alike = new Map<string, number>();
  const alikeAll = new Map<string, number>();
  for (const [id, tot] of rateTotals) {
    const counts = enoughPlayers ? players.filter((a) => a.n.has(id)).map((a) => ({ k: a.k.get(id) ?? 0, m: a.n.get(id)! })) : [];
    const enough = counts.length > EMPIRICAL_MIN;
    if (enough) alikeAll.set(id, alikeOf(counts, tot.k / tot.n, 0, 50));
    alike.set(id, Math.max(DEFAULT_ALIKE[id] ?? 0, enough ? alikeOf(counts, tot.k / tot.n, ALIKE_TRIM, 50) : 0));
  }
  const looks = { player: players.filter((a) => a.att.v > 0).map((a) => a.att), match: players.flatMap((a) => [...a.am.values()].filter((x) => x.v > 0)) };
  const habitAll = { player: habitOf(looks.player), match: habitOf(looks.match) };
  const habit = {
    player: Math.max(DEFAULT_HABIT.player, enoughPlayers ? habitOf(looks.player, ALIKE_TRIM) : 0),
    match: Math.max(DEFAULT_HABIT.match, enoughPlayers ? habitOf(looks.match, ALIKE_TRIM) : 0),
  };
  const looked = (x: { h: number; e: number; v: number }, habits: number) => (x.h - x.e) / Math.sqrt(x.v + habits * x.e ** 2);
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
        // With enough other moments they say how rare it is; a limit nobody passes needs no help from the rule.
        if (sig.judge.hardLimit !== undefined && others < LIMIT_KNOWN && (low ? v <= sig.judge.hardLimit : v >= sig.judge.hardLimit)) p = Math.min(p, 1e-3);
        return p;
      };
      const extremes = (vals: ArrayLike<number>, n: number) => {
        const ext = Array.from(vals).sort((x, y) => (low ? x - y : y - x));
        return ext.slice(0, n).map(pOf);
      };
      const kOfN = (vals: ArrayLike<number>) => together(extremes(vals, 5), vals.length);
      ps.set(id, kOfN(mine));
      if (!a.base) a.tail.set(id, { ps: extremes(mine, 24), n: mine.length });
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
      ps.set(id, alikeTail(k, n, r0, alike.get(id) ?? 0));
      a.r0.set(id, r0);
      const ms = a.rm.get(id);
      if (ms && ms.size > 1) perMatchOf(a.key).set(id, [...ms.values()].map(([mn, mk]) => binomTail(mk, mn, r0)));
      signalIds.add(id);
      for (const s of a.picks.get(id) ?? []) s.pLegit = r0;
    }
    if (a.att.v > 0) {
      // One match strays further from what is usual than many together do.
      const z = looked(a.att, habit.player + Math.max(0, habit.match - habit.player) / a.am.size);
      a.attZ = z;
      const runs = a.picks.get('attention') ?? [];
      const bestRun = runs.reduce((m, s) => Math.min(m, s.pLegit), 1);
      ps.set('attention', Math.min(normalTail(z), Math.min(1, bestRun * Math.max(1, runs.length))));
      signalIds.add('attention');
      if (a.am.size > 1) perMatchOf(a.key).set('attention', [...a.am.values()].filter((x) => x.v > 0).map((x) => normalTail(looked(x, habit.match))));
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
      c.set(id, { p: 1, k: ku, m: list.length });
    }
  }
  // One player's matches are more alike than two players': the same hand, mouse and role.
  const crossAlike = new Map<string, number>();
  const crossAlikeAll = new Map<string, number>();
  for (const id of signalIds) {
    const counts = players.map((a) => cross.get(a.key)?.get(id)).filter((c) => c !== undefined);
    const q = crossRate.get(id)!;
    const enough = counts.length > EMPIRICAL_MIN;
    if (enough) crossAlikeAll.set(id, alikeOf(counts, q));
    const own = Math.max(DEFAULT_CROSS_ALIKE[id] ?? 0, enough ? alikeOf(counts, q, ALIKE_TRIM) : 0);
    crossAlike.set(id, own);
    for (const c of counts) if (c.k >= 2) c.p = alikeTail(c.k, c.m, q, own);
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
  const typical = new Map([...sorted].map(([id, v]) => [id, quantile(v, 0.5)]));
  const spread = (id: string, p: number) => (phi.has(id) ? normalTail(probit(p) / Math.sqrt(phi.get(id)!)) : p);
  /** All of a player's evidence (log10) from each signal's p and its test across matches. */
  const total = (ps: Iterable<[string, number]>, pcOf: (id: string) => number): number => {
    const fam = new Map<Family, number>();
    for (const [id, p] of ps) {
      const sig = signalById(id);
      if (!sig) continue;
      let e = llrOf(p, sig.judge.power, sig.judge.cap);
      const pc = pcOf(id);
      if (pc < 1) e = Math.max(e, llrOf(Math.min(1, 2 * pc), sig.judge.power, sig.judge.cap + CROSS_EXTRA));
      fam.set(sig.family, (fam.get(sig.family) ?? 0) + e);
    }
    let sum = -Math.log10(nSignals);
    for (const [f, v] of fam) sum += Math.min(FAMILY_CAP[f], v);
    return Math.max(0, sum);
  };
  const chanceOf = (e: number) => {
    const o = (prior / (1 - prior)) * Math.pow(10, e);
    return o / (1 + o);
  };
  /** The middle 80 % of the answers when the player's moments, shares and matches are drawn again. */
  const rangeOf = (a: PlayerAcc): [number, number] => {
    const rand = rng(a.key);
    const own = pana.get(a.key)!;
    const answers: number[] = [];
    for (let d = 0; d < DRAWS; d++) {
      const ps: [string, number][] = [];
      for (const [id, p0] of own) {
        const tail = a.tail.get(id);
        let p = p0;
        if (tail) {
          const drawn: number[] = [];
          for (const q of tail.ps) {
            for (let c = poisson1(rand); c > 0 && drawn.length < 5; c--) drawn.push(q);
            if (drawn.length >= 5) break;
          }
          p = together(drawn, tail.n);
        } else if (a.r0.has(id)) {
          const n = a.n.get(id)!;
          // Half a moment each way: a player who hit every time could still have missed one.
          p = alikeTail(binomialDraw(rand, n, ((a.k.get(id) ?? 0) + 0.5) / (n + 1)), n, a.r0.get(id)!, alike.get(id) ?? 0);
        } else if (id === 'attention' && a.attZ !== undefined) {
          p = normalTail(a.attZ + normalDraw(rand) * Math.sqrt(phi.get(id) ?? 1));
        } else {
          const list = a.picks.get(id) ?? [];
          p = list.reduce((m, s) => (poisson1(rand) > 0 && Number.isFinite(s.pLegit) ? Math.min(m, s.pLegit) : m), 1);
        }
        ps.push([id, spread(id, p)]);
      }
      answers.push(total(ps, (id) => {
        const c = cross.get(a.key)?.get(id);
        if (!c || c.k < 2) return 1;
        const k = binomialDraw(rand, c.m, c.k / c.m);
        if (k < 2) return 1;
        return alikeTail(k, c.m, crossRate.get(id)!, crossAlike.get(id)!);
      }));
    }
    answers.sort((x, y) => x - y);
    return [chanceOf(answers[Math.floor(DRAWS * 0.1)]), chanceOf(answers[Math.ceil(DRAWS * 0.9) - 1])];
  };

  // The ranges first: below, every kept moment's p is changed to one for the chances the player had.
  const ranges = new Map<string, [number, number]>();
  const likely = players.filter((a) => !a.base).map((a) => {
    const crossOf = (id: string) => cross.get(a.key)?.get(id)?.p ?? 1;
    return { a, e: total(pfinal.get(a.key) ?? [], crossOf) };
  }).sort((x, y) => y.e - x.e);
  for (const { a, e } of likely.slice(0, RANGED)) {
    const [lo, hi] = rangeOf(a);
    ranges.set(a.key, [Math.min(lo, chanceOf(e)), Math.max(hi, chanceOf(e))]);
  }

  const verdicts: PlayerVerdict[] = players.filter((a) => !a.base).map((a) => {
    const ps = pfinal.get(a.key) ?? new Map<string, number>();
    const signals: PlayerVerdict['signals'] = {};
    const pcs = new Map<string, number>();
    for (const [id, p] of ps) {
      const sig = signalById(id);
      if (!sig) continue;
      let llr = llrOf(p, sig.judge.power, sig.judge.cap);
      const c = cross.get(a.key)?.get(id);
      let pc = 1;
      if (c && c.k >= 2) {
        pc = c.p;
        // Two tests looked at, the better one taken.
        llr = Math.max(llr, llrOf(Math.min(1, 2 * pc), sig.judge.power, sig.judge.cap + CROSS_EXTRA));
      }
      pcs.set(id, pc);
      const picks = a.picks.get(id) ?? [];
      signals[id] = { n: a.values.get(id)?.length ?? a.n.get(id) ?? picks.length, unusual: picks.filter((s) => s.pLegit < 0.01).length, llr, p, ...(a.r0.has(id) ? { share: (a.k.get(id) ?? 0) / Math.max(1, a.n.get(id) ?? 0), others: a.r0.get(id)! } : {}), ...(c ? { matchesUnusual: c.k, matchesWith: c.m, pCross: pc } : {}) };
    }
    const llr = total(ps, (id) => pcs.get(id) ?? 1);
    const likelihood = chanceOf(llr);
    // The moments to look at: each one's p for the chances the player had at it (a one-in-a-thousand moment among
    // a thousand of theirs is no surprise), and first those of the signals that stood out for the player.
    const top: Situation[] = [];
    const rank = new Map<Situation, number>();
    for (const [id, list] of a.picks) {
      const sig = signalById(id);
      if (!sig) continue;
      const chances = sig.judge.kind === 'self' ? 1 : Math.max(1, a.values.get(id)?.length ?? a.n.get(id) ?? list.length);
      const standing = signals[id]?.llr ?? 0;
      let shown = 0;
      for (const s of [...list].sort((x, y) => x.pLegit - y.pLegit)) {
        if (!Number.isFinite(s.pLegit)) continue;
        s.pLegit = Math.min(1, s.pLegit * (sig.judge.kind === 'value' || sig.judge.kind === 'spot' ? chances : 1));
        s.llr = llrOf(s.pLegit, sig.judge.power, sig.judge.cap);
        s.typical = typical.get(id);
        // One moment of a pattern says little; where the pattern stands out, its clearest moments are shown for it.
        if (standing > 0.05 && shown < (sig.judge.kind === 'rate' ? SHARE_MOMENTS : MOMENTS)) s.llr = Math.max(s.llr, standing);
        shown++;
        if (s.llr <= 0.05) continue;
        top.push(s);
        rank.set(s, s.llr + 2 * standing);
      }
    }
    top.sort((x, y) => rank.get(y)! - rank.get(x)!);
    if (a.attZ !== undefined && signals.attention) Object.assign(signals.attention, { z: Math.round(a.attZ * 10) / 10, looks: a.att.h, expected: Math.round(a.att.e) });
    return { key: a.key, name: a.name, matches: [...a.matches], likelihood, range: ranges.get(a.key), moments: Object.values(signals).reduce((n, x) => n + x.n, 0), llr, signals, top: top.slice(0, 40) };
  });
  verdicts.sort(byLikelihood);

  const sigSummary: Scored['signals'] = {};
  for (const [id, a] of sorted) {
    sigSummary[id] = { n: a.length, players: players.filter((p) => p.values.has(id)).length, median: quantile(a, 0.5), p10: quantile(a, 0.1), p90: quantile(a, 0.9) };
  }
  for (const [id, t] of rateTotals) sigSummary[id] = { n: t.n, players: players.filter((p) => p.n.has(id)).length, median: t.n ? t.k / t.n : NaN, p10: NaN, p90: NaN };
  return { players: verdicts, faults: faults.filter((f) => names.has(f.match)), signals: sigSummary, matches: checked.length, compared: { players: players.filter((a) => a.base).length, matches: others.length }, phi: Object.fromEntries(phi), crossRate: Object.fromEntries(crossRate), crossAlike: Object.fromEntries(crossAlike), crossAlikeAll: Object.fromEntries(crossAlikeAll), alikeAll: Object.fromEntries(alikeAll), habitAll };
}

export type { Observation };
