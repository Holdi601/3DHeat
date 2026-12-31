/**
 * A volley's verdict in plain words: was the aim off, was it the target turning, or was the spread bad luck?
 * And the same over many volleys. Pure: numbers in (`volleys.ts`), a verdict out; the panel words it.
 *
 * - Aim quality: the hits a volley would get on average with its aim, against those with a perfect aim (the
 *   target's middle on the water) and the same spread (`hitsExpected / hitsBest`). Good from `GOOD_AIM` on.
 * - Lead against manoeuvre: the aim against where the target's course and speed at the shot would have taken it
 *   (what the shooter could know), and the target's own change of course against that. An aim right for the
 *   course of a target that turned or changed speed is the target's doing, not the aim's.
 * - Luck: where the hits sit among the outcomes the spread gives with that aim (`luckP`, a mid-p percentile):
 *   under `UNLUCKY` unlucky, over `LUCKY` lucky. Grouping: how tight the shells lay against chance (`spreadP`).
 * - A single shell judged in the upright plane at the target (War Thunder, `aimUp`): high or low instead of short
 *   or long, only past `UP_OFF` (the replay's gun pitch is rough); a path into the ground (`missReason` "ground")
 *   is the ground's doing; a miss with the aim on is said plainly to be unexplained (a building, the target's
 *   shape, luck: the replay cannot tell). A wall between a shooter and the whole target (CS2: `cover`, and `wall`
 *   where the bullet's line was on it) is the wall's doing: no aim from there could hit.
 */

import type { Volley } from './volleys';

export const GOOD_AIM = 0.7;
export const FAIR_AIM = 0.4;
/**
 * Luck is said only past the one-sided 5 % mark (1.64 standard deviations): the luck model is approximate (over 30
 * replays its percentiles beyond 10 km are still a little off level, chi-square 42-76 on 10 bands held out).
 */
export const UNLUCKY = 0.05;
export const LUCKY = 0.95;
/** A volley's grouping is called tight or wide past these (a description, not a verdict). */
export const TIGHT = 0.15;
export const WIDE = 0.85;
/** An aim within this share of the target's length of where its course led is right for the course. */
export const LEAD_RIGHT = 0.5;
/** Metres a single shell must pass over or under the target's middle before it is called high or low (War
 *  Thunder's converter: up and down the reading is only good to about 4 m). */
export const UP_OFF = 4;
/** Where the hits sit over the target box's middle (the converter's `HIT_LIFT`, metres). */
export const UP_LIFT = 0.4;

export type AimGrade = 'good' | 'fair' | 'off' | 'unknown';
export type Cause = 'none' | 'aim' | 'turn' | 'luck' | 'cover' | 'unknown';
export type Luck = 'unlucky' | 'normal' | 'lucky' | null;
export type Grouping = 'tight' | 'normal' | 'wide' | null;

export interface Verdict {
  grade: AimGrade;
  /** Hits with this aim against a perfect aim, 0..1; NaN unknown. */
  quality: number;
  /** The biggest part of the aim's error, for words: short, long, left, right; null where it was on. */
  range: 'short' | 'long' | 'high' | 'low' | null;
  side: 'left' | 'right' | null;
  /** The aim's error, game metres and target lengths. */
  offMetres: number;
  offLengths: number;
  /** Led too little / too much where the error was across a crossing target; null otherwise. */
  lead: 'little' | 'much' | null;
  /** The target turned or changed speed while the shells flew, and the aim was right for its course. */
  turned: boolean;
  cause: Cause;
  luck: Luck;
  grouping: Grouping;
  /** The words' key (`salvo.say.<key>`) for the one-line verdict. */
  say: string;
}

const fin = Number.isFinite;

/** A share of a ship's length that counts as on target, for the words "short" or "left". */
const ON = 0.25;

export function verdictOf(v: Volley): Verdict {
  const L = v.targetLength > 0 ? v.targetLength : NaN;
  const quality = fin(v.hitsExpected) && v.hitsBest > 0 ? Math.min(1, v.hitsExpected / v.hitsBest) : NaN;
  const grade: AimGrade = !v.target || !fin(quality) ? 'unknown' : quality >= GOOD_AIM ? 'good' : quality >= FAIR_AIM ? 'fair' : 'off';
  const upright = isUpright(v);
  const lift = upLiftOf(v);
  const upMark = fin(v.upOff) ? v.upOff : UP_OFF / (v.unitMetres || 1);
  const upOff = upright ? v.aimUp - lift : NaN;
  const off = fin(v.aimSide) && fin(v.aimRange) ? Math.hypot(v.aimSide, v.aimRange) : fin(v.aimSide) && upright ? Math.hypot(v.aimSide, upOff) : NaN;
  const offLengths = fin(off) && fin(L) ? off / L : NaN;
  const range: Verdict['range'] = upright
    ? Math.abs(upOff) > upMark ? (upOff < 0 ? 'low' : 'high') : null
    : fin(v.aimRange) && fin(L) && Math.abs(v.aimRange) > ON * L ? (v.aimRange < 0 ? 'short' : 'long') : null;
  const side = fin(v.aimSide) && fin(L) && Math.abs(v.aimSide) > ON * L ? (v.aimSide < 0 ? 'left' : 'right') : null;
  const leadOff = fin(v.leadSide) && fin(v.leadRange) && fin(L) ? Math.hypot(v.leadSide, v.leadRange) / L : NaN;
  const turned = grade !== 'good' && grade !== 'unknown' && v.turned && fin(leadOff) && leadOff <= LEAD_RIGHT;
  // Across a crossing target: an error the same way it moved is too much lead, the other way too little.
  let lead: Verdict['lead'] = null;
  if (!turned && grade !== 'good' && fin(v.targetSideSpeed) && fin(v.leadSide) && fin(L) && Math.abs(v.leadSide) > ON * L) {
    const crossing = Math.abs(v.targetSideSpeed) * (fin(v.seconds) ? v.seconds : 0) > ON * L;
    if (crossing) lead = Math.sign(v.leadSide) === Math.sign(v.targetSideSpeed) ? 'much' : 'little';
  }
  // Under 8 km the hits vary too much to tell luck apart (`luckJudged`): no luck said there.
  const luck: Luck = fin(v.luckP) && v.luckJudged !== false ? (v.luckP < UNLUCKY ? 'unlucky' : v.luckP > LUCKY ? 'lucky' : 'normal') : null;
  const grouping: Grouping = fin(v.spreadP) ? (v.spreadP < TIGHT ? 'tight' : v.spreadP > WIDE ? 'wide' : 'normal') : null;
  let cause: Cause = 'unknown';
  let say: string;
  if (!v.target) {
    cause = 'unknown';
    say = 'noTarget';
  } else if (v.missReason === 'sunk' && v.hits === 0) {
    // Sunk by someone else while the shells flew: nothing was left to hit.
    cause = 'none';
    say = 'targetSunk';
  } else if (v.missReason === 'ground' && v.hits === 0) {
    cause = 'cover';
    say = 'ground';
  } else if ((v.missReason === 'cover' || v.missReason === 'wall') && v.hits === 0) {
    cause = 'cover';
    say = 'stopped';
  } else if (v.cover && v.hits > 0 && grade === 'unknown') {
    // Through the wall.
    cause = 'none';
    say = 'goodHitShell';
  } else if (v.missReason === 'luck' && v.hits === 0) {
    // The bullet's own spread is known (CS2: the shot's seed): the aim was on, the spread took it off.
    cause = 'luck';
    say = 'spreadUnlucky';
  } else if (v.missReason === 'lucky' && v.hits > 0) {
    cause = 'none';
    say = 'spreadLucky';
  } else if (v.missReason === 'blocked' && v.hits === 0) {
    cause = 'none';
    say = 'bulletBlocked';
  } else if (grade === 'unknown') {
    say = 'unknown';
  } else if (turned) {
    cause = 'turn';
    say = v.speedChange > 0.15 && v.turnDegrees <= 10 ? 'speedChanged' : 'turned';
  } else if (grade === 'off' || grade === 'fair') {
    cause = 'aim';
    say = lead ? (lead === 'little' ? 'ledLittle' : 'ledMuch') : range && side ? 'offBoth' : range ? 'offRange' : side ? 'offSide' : 'offNear';
  } else if (luck === 'unlucky') {
    cause = 'luck';
    say = 'goodUnlucky';
  } else if (luck === 'lucky') {
    cause = 'none';
    say = 'goodLucky';
  } else if (luck === 'normal') {
    cause = 'none';
    say = 'goodNormal';
  } else if (upright && fin(v.hits)) {
    cause = 'none';
    say = v.hits > 0 ? 'goodHitShell' : 'goodMissShell';
  } else if (v.luckJudged === false && fin(v.hits)) {
    cause = 'none';
    say = 'goodNear';
  } else {
    cause = 'none';
    say = 'goodNoOutcome';
  }
  return {
    grade,
    quality,
    range,
    side,
    offMetres: fin(off) ? off * v.unitMetres : NaN,
    offLengths,
    lead,
    turned,
    cause,
    luck,
    grouping,
    say,
  };
}

/** Data units over the target's middle where hits sit: the converter's, else War Thunder's metres. */
export function upLiftOf(v: Pick<Volley, 'upLift' | 'unitMetres'>): number {
  return Number.isFinite(v.upLift) ? v.upLift : UP_LIFT / (v.unitMetres || 1);
}

/** Whether the converter knows the gun's line and spread exactly (CS2, World of Tanks), not from rough angles (War Thunder). */
export const isExact = (v: Pick<Volley, 'upLift'>): boolean => Number.isFinite(v.upLift);

/**
 * A single shell judged in the upright plane at its target (War Thunder, CS2), not a volley on the water: it has
 * `aimUp`, or (no target to judge it against) no ellipse on the water either.
 */
export function isUpright(v: Pick<Volley, 'aimUp' | 'aimRange' | 'ellipseSide'>): boolean {
  if (Number.isFinite(v.aimRange)) return false;
  return Number.isFinite(v.aimUp) || !(v.ellipseSide > 0);
}

export interface Summary {
  volleys: number;
  /** Volleys with a target and an outcome known. */
  judged: number;
  shells: number;
  hits: number;
  expected: number;
  /** Of the volleys whose luck is judged (from 8 km): hits, expected hits, and the hits' variance about them (the
   *  converter's beta-binomial per volley, `luckRho`). */
  luckHits: number;
  luckExpected: number;
  variance: number;
  best: number;
  /** Aim grade counts over volleys with a target. */
  grades: Record<AimGrade, number>;
  causes: Record<Cause, number>;
  /** Luck percentiles in ten bins (0-0.1, ..). */
  luck: number[];
  grouping: number[];
  /** By range band (km from `bandKm`): volleys, median aim error (m), median quality, hits, expected. */
  bands: { from: number; to: number; volleys: number; offMetres: number; quality: number; hits: number; expected: number }[];
  /** Shell offsets in the ellipse, a `grid` x `grid` count over -1..1 (across, up). */
  heat: number[];
  grid: number;
}

const median = (a: number[]): number => {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** How far off the target was, metres: a volley's range is written in them, a single shell's in the data's units (CS2: inches). */
export function rangeMetres(v: Pick<Volley, 'distance' | 'unitMetres' | 'aimUp' | 'aimRange' | 'ellipseSide'>): number {
  return isUpright(v) ? v.distance * (v.unitMetres || 1) : v.distance;
}

/** The range bands of single shells, km: half a kilometre for tanks, ten metres where nobody shoots further than some rooms. */
export function shotBandKm(vs: readonly Volley[]): number {
  const far = vs.map(rangeMetres).filter(fin).sort((a, b) => a - b);
  return far.length && far[Math.floor((far.length - 1) * 0.9)] < 200 ? 0.01 : 0.5;
}

export function summarise(vs: readonly Volley[], bandKm = 4, grid = 15): Summary {
  const s: Summary = {
    volleys: vs.length,
    judged: 0,
    shells: 0,
    hits: 0,
    expected: 0,
    luckHits: 0,
    luckExpected: 0,
    variance: 0,
    best: 0,
    grades: { good: 0, fair: 0, off: 0, unknown: 0 },
    causes: { none: 0, aim: 0, turn: 0, luck: 0, cover: 0, unknown: 0 },
    luck: new Array(10).fill(0),
    grouping: new Array(10).fill(0),
    bands: [],
    heat: new Array(grid * grid).fill(0),
    grid,
  };
  const bands = new Map<number, { off: number[]; q: number[]; hits: number; expected: number; n: number }>();
  for (const v of vs) {
    const w = verdictOf(v);
    s.shells += v.shells;
    s.grades[w.grade]++;
    s.causes[w.cause]++;
    for (let i = 0; i < v.shellH.length; i++) {
      const gx = Math.floor(((v.shellH[i] + 1) / 2) * grid);
      const gy = Math.floor(((v.shellV[i] + 1) / 2) * grid);
      if (gx >= 0 && gx < grid && gy >= 0 && gy < grid) s.heat[gy * grid + gx]++;
    }
    if (fin(v.spreadP)) s.grouping[Math.min(9, Math.floor(v.spreadP * 10))]++;
    if (!v.target || !fin(v.hits)) continue;
    s.judged++;
    s.hits += v.hits;
    // Stopped on the way (an island, a wall), or the target sunk before the shells came down, and none hit: no aim
    // could hit, so it adds nothing to what was to be expected (its own card still says what the aim would have got with nothing in the way).
    const counts = w.cause !== 'cover' && w.say !== 'targetSunk';
    s.expected += counts && fin(v.hitsExpected) ? v.hitsExpected : 0;
    if (counts && fin(v.hitsExpected) && v.shells > 0 && v.luckJudged !== false) {
      const n = v.shells;
      const p = Math.min(Math.max(v.hitsExpected / n, 0), 1);
      s.variance += n * p * (1 - p) * (1 + (n - 1) * (fin(v.luckRho) ? v.luckRho : LUCK_RHO));
      s.luckHits += v.hits;
      s.luckExpected += v.hitsExpected;
    }
    s.best += counts && fin(v.hitsBest) ? v.hitsBest : 0;
    const u = v.luckJudged === false || !counts ? null : luckDraw(v);
    if (u !== null) s.luck[Math.min(9, Math.floor(u * 10))]++;
    const b = Math.floor(rangeMetres(v) / 1000 / bandKm + 1e-9);
    if (!fin(b)) continue;
    let e = bands.get(b);
    if (!e) bands.set(b, (e = { off: [], q: [], hits: 0, expected: 0, n: 0 }));
    e.n++;
    if (fin(w.offMetres)) e.off.push(w.offMetres);
    if (fin(w.quality)) e.q.push(w.quality);
    e.hits += v.hits;
    e.expected += counts && fin(v.hitsExpected) ? v.hitsExpected : 0;
  }
  s.bands = [...bands.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([b, e]) => ({ from: b * bandKm, to: (b + 1) * bandKm, volleys: e.n, offMetres: median(e.off), quality: median(e.q), hits: e.hits, expected: e.expected }));
  return s;
}

/**
 * The radius (in ellipse units) within which a share `q` of shells land, for the game's spread: distance a
 * half-normal of sigma `1/sigmaCount` cut at the edge. For the rings drawn in the ellipse.
 */
export function ringRadius(sigmaCount: number, q: number): number {
  const s = 1 / Math.max(sigmaCount, 0.1);
  const cdf = (r: number) => erf(r / (s * Math.SQRT2));
  const top = cdf(1);
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 40; i++) {
    const m = (lo + hi) / 2;
    if (cdf(m) / top < q) lo = m;
    else hi = m;
  }
  return (lo + hi) / 2;
}

/** Abramowitz-Stegun 7.1.26: error function, |error| < 1.5e-7. */
export function erf(x: number): number {
  const sgn = x < 0 ? -1 : 1;
  const a = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * a);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a);
  return sgn * y;
}

/** What the target changed while the shells flew, as the key of its words: only what passed the converter's
 *  mark for `targetTurned` (10° of course, 15 % of its speed). */
export function turnedKey(v: Pick<Volley, 'turnDegrees' | 'speedChange'>): 'salvo.turnedCourse' | 'salvo.turnedSpeed' | 'salvo.turnedBoth' {
  const course = Number.isFinite(v.turnDegrees) && v.turnDegrees > 10;
  const sped = Number.isFinite(v.speedChange) && Math.abs(v.speedChange) > 0.15;
  return course && sped ? 'salvo.turnedBoth' : sped ? 'salvo.turnedSpeed' : 'salvo.turnedCourse';
}

/**
 * Where a volley's hits sit among the outcomes chance gives, drawn evenly within the outcome's own share:
 * P(X < hits) + w * P(X = hits), X ~ Binomial(shells, hitsExpected / shells), w fixed per volley. Over many volleys
 * these are level when the model is right; the mid-p (`luckP`, w = 1/2) piles up in the middle where few hits were
 * to be expected (a miss of 0.3 expected is 0.37 every time). For the histogram only; null where hits are unknown.
 */
export function luckDraw(v: Pick<Volley, 'hits' | 'hitsExpected' | 'shells' | 'time' | 'row'> & Partial<Pick<Volley, 'luckBelow' | 'luckAt'>>): number | null {
  if (!fin(v.hits) || !fin(v.hitsExpected) || !(v.shells > 0)) return null;
  const w = evenDraw(v);
  // The converter's own (a beta-binomial: a volley's hit chance is only roughly known); a binomial for older files.
  if (fin(v.luckBelow) && fin(v.luckAt)) return Math.min((v.luckBelow as number) + w * (v.luckAt as number), 1);
  const n = Math.round(v.shells);
  const k = Math.round(v.hits);
  const p = Math.min(Math.max(v.hitsExpected / n, 0), 1);
  let below = 0;
  let pmf = Math.pow(1 - p, n);
  for (let i = 0; i < k && i <= n; i++) {
    below += pmf;
    pmf = p >= 1 ? (i + 1 === n ? 1 : 0) : (pmf * (n - i) * p) / ((i + 1) * (1 - p));
  }
  if (k > n) return 1;
  return Math.min(below + w * pmf, 1);
}

/** A fixed draw in [0, 1) per volley: the same picture each time it is drawn. */
function evenDraw(v: Pick<Volley, 'row' | 'time'>): number {
  let h = Math.imul((v.row | 0) ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(Math.round(v.time * 1000) | 0, 0xc2b2ae35);
  h ^= h >>> 15;
  h = Math.imul(h, 0x27d4eb2f);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

/**
 * How much a volley's hits vary beyond independent shells, as the converter has it (`aiming.LUCK_RHO` of
 * heat3d-wows: a volley's hit chance is only roughly known). Keep the two equal.
 */
export const LUCK_RHO = 0.4;

/**
 * Whether the hits of many volleys stand off the expected by more than chance: fewer or more than 1.64 standard
 * deviations (one side, 5 %), else even. 85 hits for 100.5 expected over 31 volleys is luck evening out.
 */
export function luckOfMany(s: Pick<Summary, 'luckHits' | 'luckExpected' | 'variance'>): 'below' | 'above' | 'even' | 'none' {
  if (!(s.luckExpected > 0) || !(s.variance > 0)) return 'none';
  const z = (s.luckHits - s.luckExpected) / Math.sqrt(s.variance);
  return z < -1.64 ? 'below' : z > 1.64 ? 'above' : 'even';
}
