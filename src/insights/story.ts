/**
 * The match story: what won or lost it, who stood out and why, which spots
 * paid off or cost, and - over several matches - whether a side or a vehicle
 * wins too often. Counted on the main thread from the caster's kill list
 * (`cast/source.ts`: one kill a kill, one death a death, a player's lives one
 * player), so a number said here is a number of real destructions.
 *
 * Every finding carries:
 * - `claims`: each number it states, with how to count it again from the raw
 *   rows (`validate.ts` does, and drops a finding whose numbers do not hold);
 * - `moments`: the kills or deaths it rests on, each a place and a time the
 *   panel jumps the replay to;
 * - a tight place where it is about one: the hull of the points it counts.
 */

import { matchesOf, pickedMatches, type MatchEntry } from '../match/matches';
import { aboutPeople } from '../data/people';
import { UNIT_KIND_COLUMN } from '../data/unitTracks';
import { domainOf } from '../ui/replay/domain';
import { prettyVehicle } from '../ui/replay/units';
import { PLAYER_MATCHES } from './curate';
import type { Dataset, FilterSpec } from '../state/types';
import { castSteps, matchRows, type CastSource } from './cast/source';
import { fisher, rng } from './cqb/model';
import { matchFacts } from './matchFacts';
import { rowMatch } from './validate';
import type { Duel } from './conditions';
import { binomUpper } from './stats';
import type { CastKill } from './cast/moments';
import { poissonLower, poissonUpper } from './storyStats';
import type { Insight, InsightClaim, InsightMoment, InsightPlace } from './types';
import { rowReader } from '../data/packed';

/** Kill-from points closer than this (metres) are one spot. */
const SPOT_METRES = 150;
/** On ground where the fighting is this wide or wider; on a smaller one (a town's few streets) a spot is as much smaller. */
const SPOT_GROUND = 1500;
/** Smallest spot drawn, metres across. */
const MIN_SPOT_METRES = 40;

interface PlayerTally {
  name: string;
  team: number;
  ai: boolean;
  /** Its tracks, each with the match it is of: `track * SPAN + match`. */
  tracks: Set<number>;
  kills: CastKill[];
  deaths: number;
  matches: Set<number>;
}

/** More matches than a load has. */
const SPAN = 1 << 20;
/** A claim's tracks, each in its own match. */
const tracksOf = (keys: Iterable<number>) => {
  const k = [...keys];
  return { tracks: k.map((x) => Math.floor(x / SPAN)), inMatch: k.map((x) => x % SPAN) };
};

interface MatchStory {
  entry: MatchEntry;
  /** Its index in the story's list of matches. */
  m: number;
  src: CastSource;
  kills: CastKill[];
  /** Every death, one a destruction (`CastSource.losses`). */
  losses: CastKill[];
  winner: number;
  teams: number[];
  /** What each of its tracks drives. */
  drives: Map<number, string>;
}

export interface StoryInput {
  ds: Dataset;
  filters: FilterSpec[];
  session: number;
  /** World units in a metre. */
  upm: number;
}

export interface StoryResult {
  insights: Insight[];
  /** The matches told, in the order claims name them (`InsightClaim.match`). */
  matches: MatchEntry[];
  /** The kills whose two sides are both tracks of the data, for `conditions.ts`. */
  duels: Duel[];
}

const metres = (v: number, upm: number) => v / (upm > 0 ? upm : 1);
const median = (v: number[]) => {
  if (!v.length) return NaN;
  const s = [...v].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

/** The convex hull of points on the ground (x, z), counter-clockwise. */
export function hull(points: [number, number][]): [number, number][] {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o: number[], a: number[], b: number[]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: [number, number][] = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper: [number, number][] = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

/**
 * The smallest region holding most of the points: those within the distance
 * that holds `share` of them from their medoid (the point with most others
 * near it), as a hull grown by a margin. Null for fewer than three.
 */
export function tightPlace(points: [number, number, number][], upm: number, share = 0.85): InsightPlace | null {
  if (points.length < 3) return null;
  const n = points.length;
  const near = SPOT_METRES * upm;
  let best = 0;
  let bestN = -1;
  // Of very many points, every so-manieth stands for its neighbours.
  const step = Math.max(1, Math.ceil(n / 1000));
  for (let i = 0; i < n; i += step) {
    let c = 0;
    for (let j = 0; j < n; j += step) if (Math.hypot(points[i][0] - points[j][0], points[i][2] - points[j][2]) <= near) c++;
    if (c > bestN) [best, bestN] = [i, c];
  }
  const cx = points[best][0];
  const cz = points[best][2];
  const d = points.map((p) => Math.hypot(p[0] - cx, p[2] - cz)).sort((a, b) => a - b);
  const cut = d[Math.min(n - 1, Math.ceil(share * n) - 1)];
  const inside = points.filter((p) => Math.hypot(p[0] - cx, p[2] - cz) <= cut + 1e-6);
  // Grown by a margin, so a thin line of points (three shots along a hedge) still reads as a place.
  const margin = Math.max(MIN_SPOT_METRES * upm * 0.5, cut * 0.1);
  // The hull, grown by the margin away from the centre, so a point on its edge is inside.
  const h = hull(inside.map((p) => [p[0], p[2]] as [number, number]));
  const mx = h.reduce((a, p) => a + p[0], 0) / Math.max(1, h.length);
  const mz = h.reduce((a, p) => a + p[1], 0) / Math.max(1, h.length);
  const grown = h.map(([x, z]) => {
    const l = Math.hypot(x - mx, z - mz) || 1;
    return [x + ((x - mx) / l) * margin, z + ((z - mz) / l) * margin] as [number, number];
  });
  let radius = 0;
  for (const [x, z] of grown) radius = Math.max(radius, Math.hypot(x - mx, z - mz));
  radius = Math.max(radius, (MIN_SPOT_METRES * upm) / 2);
  const ys = inside.map((p) => p[1]).sort((a, b) => a - b);
  return { x: mx, y: ys[Math.floor(ys.length / 2)], z: mz, radius, grid: 'fine', cell: Math.max(1, upm), hull: grown.length >= 3 ? grown : undefined };
}

/** Whether a ground point lies in a place: in its hull where it has one, else in its circle. */
export function inPlace(pl: InsightPlace, x: number, z: number): boolean {
  const h = pl.hull;
  if (!h || h.length < 3) return Math.hypot(x - pl.x, z - pl.z) <= pl.radius;
  let inside = false;
  for (let i = 0, j = h.length - 1; i < h.length; j = i++) {
    const [xi, zi] = h[i];
    const [xj, zj] = h[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

/** The stretch of at most `W` seconds in which `whose` (+1, -1, in time order) adds up to the most. */
export function widestGap(times: readonly number[], whose: ArrayLike<number>, W: number): { i: number; j: number; net: number } | null {
  let best: { i: number; j: number; net: number } | null = null;
  let j = -1;
  let net = 0;
  for (let i = 0; i < times.length; i++) {
    while (j + 1 < times.length && times[j + 1] <= times[i] + W) net += whose[++j];
    if (!best || net > best.net) best = { i, j, net };
    net -= whose[i];
  }
  return best;
}

/** How often sides drawn at random over the same moments open a gap at least this wide. */
function turnChance(times: number[], whose: number[], W: number, net: number, draws = 999): number {
  const r = rng(7);
  const w = [...whose];
  let hit = 0;
  for (let d = 0; d < draws; d++) {
    for (let i = w.length - 1; i > 0; i--) {
      const k = Math.floor(r() * (i + 1));
      [w[i], w[k]] = [w[k], w[i]];
    }
    if (widestGap(times, w, W)!.net >= net) hit++;
  }
  return (hit + 1) / (draws + 1);
}

/** The story looks for spots among at most this many kills. */
const SPOT_KILLS = 5000;
/** From this many points on, clusters are found on squares of an eighth of `near` rather than point against point. */
const MANY_POINTS = 1500;

/** `clusters` for many points: the best square's surroundings, by counts per square. */
function clustersBySquares<T>(items: T[], at: (t: T) => [number, number], near: number, min: number): T[][] {
  const s = near / 8;
  const sq = new Map<string, { x: number; z: number; list: number[] }>();
  items.forEach((it, i) => {
    const [x, z] = at(it);
    const ix = Math.floor(x / s);
    const iz = Math.floor(z / s);
    const k = `${ix},${iz}`;
    const c = sq.get(k);
    if (c) c.list.push(i);
    else sq.set(k, { x: ix, z: iz, list: [i] });
  });
  const around: [number, number][] = [];
  for (let dx = -8; dx <= 8; dx++) for (let dz = -8; dz <= 8; dz++) if (dx * dx + dz * dz <= 64) around.push([dx, dz]);
  const out: T[][] = [];
  // The callers take the first few.
  while (out.length < 6) {
    let best: string[] = [];
    let bestN = 0;
    for (const c of sq.values()) {
      let n = 0;
      const keys: string[] = [];
      for (const [dx, dz] of around) {
        const k = `${c.x + dx},${c.z + dz}`;
        const o = sq.get(k);
        if (o) {
          n += o.list.length;
          keys.push(k);
        }
      }
      if (n > bestN) [bestN, best] = [n, keys];
    }
    if (bestN < min) break;
    const list: number[] = [];
    for (const k of best) {
      for (const i of sq.get(k)!.list) list.push(i);
      sq.delete(k);
    }
    out.push(list.map((i) => items[i]));
  }
  return out;
}

/** Greedy clusters of points within `near` of a centre, biggest first, each at least `min` points. */
export function clusters<T>(items: T[], at: (t: T) => [number, number], near: number, min: number): T[][] {
  if (items.length > MANY_POINTS) return clustersBySquares(items, at, near, min);
  const n = items.length;
  const x = new Float64Array(n);
  const z = new Float64Array(n);
  items.forEach((it, i) => ([x[i], z[i]] = at(it)));
  const close = (i: number, j: number) => {
    const dx = x[i] - x[j];
    const dz = z[i] - z[j];
    return Math.sqrt(dx * dx + dz * dz) <= near;
  };
  // How many each one has around it, itself with them: counted once, and taken off as points go into a cluster.
  const around = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    if (close(i, i)) around[i]++;
    for (let j = i + 1; j < n; j++)
      if (close(i, j)) {
        around[i]++;
        around[j]++;
      }
  }
  const gone = new Uint8Array(n);
  const out: T[][] = [];
  for (;;) {
    let best = -1;
    for (let i = 0; i < n; i++) if (!gone[i] && around[i] > (best < 0 ? 0 : around[best])) best = i;
    if (best < 0 || around[best] < min) return out;
    const members: number[] = [];
    for (let j = 0; j < n; j++) if (!gone[j] && close(best, j)) members.push(j);
    out.push(members.map((j) => items[j]));
    for (const j of members) gone[j] = 1;
    for (const j of members) for (let i = 0; i < n; i++) if (!gone[i] && close(i, j)) around[i]--;
  }
}

function clock(t: number, start: number): number {
  return Math.max(0, t - start);
}

/** A ship's class and name out of World of Warships' id ("PGSC598-Black-Mainz"). */
const SHIP_ID = /^P[A-Z]S[A-Z]\d{3}-/;

const words = new WeakMap<string[], string[]>();
/** A vehicle column's names made readable, once for all matches. */
const wordsOf = (names: string[]) =>
  words.get(names) ?? words.set(names, names.map((l) => (SHIP_ID.test(l) ? l.replace(SHIP_ID, '').replace(/-/g, ' ') : prettyVehicle(l.trim())).trim())).get(names)!;

/**
 * What each track of a match drives there: by the short name where the data
 * has one (War Thunder's "XM1 (Chrysler)"), else the display name, else the
 * vehicle's id made readable. Read match by match: a track's name can come up
 * again in another match, there as somebody else in something else.
 */
function* vehiclesIn(ds: Dataset, rows: Uint32Array | null): Generator<void, Map<number, string>, void> {
  const out = new Map<number, string>();
  const pick = (re: RegExp) => ds.attrs.find((x) => re.test(x.name.trim()) && x.categories);
  const a = pick(/^vehicle_?short_?name$/i) ?? pick(/^vehicle_?(display)?_?name$/i) ?? pick(/^vehicle$/i);
  if (!a || !ds.personId) return out;
  const label = wordsOf(a.categories!);
  const ids = rowReader(a);
  const n = rows ? rows.length : ds.count;
  for (let i = 0; i < n; i++) {
    if (i && i % STEP_ROWS === 0) yield;
    const r = rows ? rows[i] : i;
    const l = label[ids(r)];
    if (l && !out.has(ds.personId[r])) out.set(ds.personId[r], l);
  }
  return out;
}
const STEP_ROWS = 1 << 16;

/** How wide the kills lie along one axis, the outermost twentieth on each side left out. */
function wide(stories: readonly MatchStory[], at: (k: CastKill) => number): number {
  const v = stories.flatMap((s) => s.kills.map(at)).filter(Number.isFinite).sort((a, b) => a - b);
  return v.length ? v[Math.floor(0.95 * (v.length - 1))] - v[Math.floor(0.05 * (v.length - 1))] : 0;
}

/** Tracks that are something a unit sent out (`data/unitTracks.ts`), marked 1; null where the data knows none. */
function sentOut(ds: Dataset): Uint8Array | null {
  const a = ds.attrs.find((x) => x.name === UNIT_KIND_COLUMN && x.categories);
  if (!a || !ds.personId) return null;
  const said = Uint8Array.from(a.categories!, (c) => (c.trim() ? 1 : 0));
  if (!said.includes(1)) return null;
  const out = new Uint8Array(ds.personLabels.length);
  const ids = rowReader(a);
  for (let r = 0; r < ds.count; r++) if (said[ids(r)]) out[ds.personId[r]] = 1;
  return out;
}

/** Chance, over all the things looked at, that a finding of one kind (a turn, a player, a spot) shows up in noise. */
const STORY_CHANCE = 0.02;

export function storyOf(inp: StoryInput): StoryResult {
  const g = storySteps(inp);
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}

/** The teams with players in a match. */
const present = (src: CastSource) => [...new Set(src.input.rounds.flatMap((r) => [...r.roster.keys()]))].sort((a, b) => a - b);

/** `storyOf` in steps, for work spread over the frames; `onMatch` hears how many of the matches are read. */
export function* storySteps(inp: StoryInput, onMatch?: (done: number, of: number) => void): Generator<void, StoryResult, void> {
  const { ds, upm } = inp;
  const onFoot = aboutPeople(ds);
  const set = matchesOf(ds);
  const picked = pickedMatches(set, inp.filters, inp.session);
  const entries = picked ? set.entries.filter((e) => picked.includes(e.index)) : set.entries;
  const stories: MatchStory[] = [];
  /** The one match shown, where nobody was knocked out in it. */
  let quiet: CastSource | null = null;
  const own = entries.length > 1 ? yield* matchRows(ds, entries) : null;
  for (const [i, entry] of entries.entries()) {
    const src = yield* castSteps(ds, entry, own ? own.rows.subarray(own.start[i], own.start[i + 1]) : null);
    onMatch?.(i + 1, entries.length);
    yield;
    if (!src) continue;
    if (!src.input.kills.length) {
      if (entries.length === 1) quiet = src;
      continue;
    }
    const rounds = src.input.rounds;
    // The match's winner: its one round's, or the side that won most rounds.
    const won = new Map<number, number>();
    for (const r of rounds) if (r.winner !== undefined) won.set(r.winner, (won.get(r.winner) ?? 0) + 1);
    const ranked = [...won].sort((a, b) => b[1] - a[1]);
    const winner = ranked.length && (ranked.length === 1 || ranked[0][1] > ranked[1][1]) ? ranked[0][0] : -1;
    const fought = [...new Set(src.input.kills.flatMap((k) => [k.killerTeam, k.victimTeam]).filter((t) => t >= 0))].sort((a, b) => a - b);
    // Where only one side lost anybody and nobody is named for it, the two that were there.
    const there = fought.length < 2 ? present(src) : fought;
    const teams = there.length === 2 ? there : fought;
    stories.push({ entry, m: stories.length, src, kills: src.input.kills, losses: src.losses ?? src.input.kills, winner, teams, drives: yield* vehiclesIn(ds, own ? own.rows.subarray(own.start[i], own.start[i + 1]) : null) });
  }
  const insights: Insight[] = [];
  const matches = stories.map((s) => s.entry);
  const whoIs = new Map<string, number>();
  const duels: Duel[] = stories.flatMap((s) =>
    s.kills
      .filter((k) => (k.killerTrack ?? -1) >= 0 && (k.victimTrack ?? -1) >= 0 && (k.killerTeam < 0 || k.killerTeam !== k.victimTeam))
      .map((k) => {
        const name = k.killer >= 0 ? s.src.players[k.killer].name : `#${k.killerTrack}`;
        const who = whoIs.get(name) ?? whoIs.set(name, whoIs.size).size - 1;
        return { t: k.time, match: s.m, killer: k.killerTrack!, victim: k.victimTrack!, who, killerTeam: k.killerTeam, victimTeam: k.victimTeam };
      }),
  );
  const teamName = (t: number) => ds.teamLabels[t] ?? String(t);
  const multi = stories.length > 1;

  // Players over all the matches told, by name.
  const players = new Map<string, PlayerTally>();
  const tally = (s: MatchStory, pl: number): PlayerTally | null => {
    if (pl < 0) return null;
    const p = s.src.players[pl];
    const units = p.units.map((u) => s.src.units.units[u]);
    const key = `${p.name}\u0000${multi ? '' : p.team}`;
    let t = players.get(key);
    if (!t) players.set(key, (t = { name: p.name, team: p.team, ai: !units.some((u) => u.kind === 'player'), tracks: new Set(), kills: [], deaths: 0, matches: new Set() }));
    for (const u of units) for (const q of u.persons) t.tracks.add(q * SPAN + s.m);
    t.matches.add(s.m);
    return t;
  };
  for (const s of stories) {
    yield;
    for (const k of s.kills) if (k.killer >= 0 && (k.victim < 0 || k.victimTeam !== k.killerTeam)) tally(s, k.killer)?.kills.push(k);
    for (const k of s.losses) {
      const v = tally(s, k.victim);
      if (v) v.deaths++;
    }
  }
  // A player whose unit names no side: the side of the rows they killed from.
  for (const p of players.values()) if (p.team < 0) p.team = p.kills.find((k) => k.killerTeam >= 0)?.killerTeam ?? -1;
  const killOf = new Map<CastKill, MatchStory>();
  for (const s of stories) {
    for (const k of s.kills) killOf.set(k, s);
    for (const k of s.losses) killOf.set(k, s);
    yield;
  }
  const nameOf = (s: MatchStory, pl: number) => (pl >= 0 ? s.src.players[pl].name : '');
  const momentOf = (k: CastKill, s: MatchStory, at: 'victim' | 'killer' = 'victim'): InsightMoment => {
    const f = at === 'killer' && k.from ? k.from : [k.x, k.y, k.z];
    return {
      t: k.time,
      match: s.m,
      clock: clock(k.time, s.entry.start),
      x: f[0], y: f[1], z: f[2],
      ...(k.from ? { from: k.from } : {}),
      to: [k.x, k.y, k.z],
      killer: nameOf(s, k.killer),
      victim: nameOf(s, k.victim),
      metres: k.distance,
    };
  };
  const base = (kind: string, id: string, params: Record<string, number | string>, strength: number): Insight => ({
    id: `story.${id}`,
    detector: 'story',
    kind: `story.${kind}`,
    sentence: { key: `analysis.ins.story.${kind}.what`, params },
    strength,
    usefulness: strength,
    effect: { measure: 'count', value: 1, raw: 1, lo: null, hi: null },
    confidence: { p: 0, q: 0, level: 'high', tests: 0, method: 'counted from the rows' },
    evidence: {},
    place: null,
    time: null,
    filters: [],
    subject: {},
    ...(onFoot ? { people: true } : {}),
  });

  /** What one match's rows say beside its knock-outs. */
  function* facts(entry: MatchEntry, sides: number[]): Generator<void, void, void> {
    if (sides.length !== 2) return;
    const has = rowMatch(ds, [entry]);
    for (const fact of yield* matchFacts(ds, [entry.start, entry.end], sides as [number, number], (r) => has(r) === 0)) {
      const ins = base(fact.kind, `${fact.kind}:0`, { team: teamName(fact.team), ...(fact.other >= 0 ? { other: teamName(fact.other) } : {}), ...fact.params }, fact.strength);
      ins.evidence = fact.evidence;
      ins.claims = fact.claims;
      ins.subject = { team: teamName(fact.team) };
      if (fact.params.firstBy) ins.variant = String(fact.params.firstBy);
      insights.push(ins);
    }
  }
  if (!stories.length) {
    if (!quiet) return { insights, matches, duels };
    yield* facts(entries[0], present(quiet));
    return { insights, matches: [entries[0]], duels };
  }

  // ---- One match: the result and where it turned.
  if (!multi) {
    const s = stories[0];
    const [a, b] = s.teams;
    if (a !== undefined && b !== undefined) {
      const lost = (t: number) => s.losses.filter((k) => k.victimTeam === t).length;
      const w = s.winner >= 0 && s.teams.includes(s.winner) ? s.winner : -1;
      const first = w >= 0 ? w : lost(a) <= lost(b) ? a : b;
      const other = first === a ? b : a;
      const ins = base(w >= 0 ? 'result' : 'score', `result:${s.m}`, { team: teamName(first), other: teamName(other), losses: lost(first), otherLosses: lost(other) }, 1);
      ins.claims = [
        { what: 'deaths', value: lost(first), team: first, match: s.m },
        { what: 'deaths', value: lost(other), team: other, match: s.m },
      ];
      ins.subject = { team: teamName(first) };
      ins.evidence = { losses: lost(first), otherLosses: lost(other) };
      insights.push(ins);
      // The stretch where the gap opened most: the losses of each side in a sliding window.
      const span = Math.max(1, s.entry.end - s.entry.start);
      const W = Math.min(180, Math.max(60, span / 8));
      const deaths = s.losses.filter((k) => k.victimTeam === a || k.victimTeam === b).sort((x, y) => x.time - y.time);
      const times = deaths.map((k) => k.time);
      const whose = deaths.map((k) => (k.victimTeam === other ? 1 : -1));
      const at = widestGap(times, whose, W);
      const best = at ? { from: times[at.i], to: times[at.j], net: at.net, ks: deaths.slice(at.i, at.j + 1) } : null;
      const total = deaths.length;
      // The same losses in the same moments, their sides drawn again: a match always has a widest gap somewhere.
      if (best && best.net >= 4 && best.ks.length >= 5 && best.ks.length < total * 0.8 && turnChance(times, whose, W, best.net) < STORY_CHANCE) {
        const theirs = best.ks.filter((k) => k.victimTeam === other).length;
        const ours = best.ks.filter((k) => k.victimTeam === first).length;
        const restOther = lost(other) - theirs;
        const restFirst = lost(first) - ours;
        const ins2 = base('turn', `turn:${s.m}`, {
          team: teamName(first), other: teamName(other), fromClock: clock(best.from, s.entry.start), toClock: clock(best.to, s.entry.start),
          losses: ours, otherLosses: theirs, restLosses: restFirst, restOtherLosses: restOther,
        }, 0.97);
        ins2.moments = best.ks.map((k) => momentOf(k, s));
        ins2.claims = [
          { what: 'deaths', value: ours, team: first, match: s.m, from: best.from, to: best.to },
          { what: 'deaths', value: theirs, team: other, match: s.m, from: best.from, to: best.to },
        ];
        ins2.evidence = { losses: ours, otherLosses: theirs, restLosses: restFirst, restOtherLosses: restOther };
        insights.push(ins2);
      }
    }
  }

  if (!multi) yield* facts(stories[0].entry, stories[0].teams);

  // How big a spot is: a stretch of the ground they fight on.
  const ground = Math.max(wide(stories, (k) => k.x), wide(stories, (k) => k.z));
  const spotUpm = Math.min(upm, ground > 0 ? ground / SPOT_GROUND : upm);
  const near = SPOT_METRES * spotUpm;

  // ---- Standout players and why: most kills on their side, far above the side's usual.
  const people = [...players.values()].filter((p) => !p.ai);
  const allDist = stories.flatMap((s) => s.kills.map((k) => k.distance).filter((d): d is number => d !== null && d > 0));
  const matchDist = median(allDist);
  const standouts: PlayerTally[] = [];
  const sides = [...new Set(people.map((p) => p.team))];
  for (const side of multi ? [-2] : sides) {
    // One match of theirs is that match, not the player.
    const pool = people.filter((p) => (multi ? p.matches.size >= Math.min(PLAYER_MATCHES, stories.length) : p.team === side));
    if (pool.length < 3) continue;
    const perMatch = (p: PlayerTally) => p.kills.length / Math.max(1, p.matches.size);
    const mean = pool.reduce((a, p) => a + perMatch(p), 0) / pool.length;
    const sorted = [...pool].sort((x, y) => perMatch(y) - perMatch(x) || x.deaths - y.deaths);
    for (const p of sorted.slice(0, multi ? 2 : 1)) {
      if (p.kills.length < (multi ? 6 : 3) || perMatch(p) < 2 * mean) continue;
      // Someone is always the best: this many kills must be rare for the best of the pool at the others' rate.
      const rest = pool.reduce((a, q) => a + (q === p ? 0 : perMatch(q)), 0) / (pool.length - 1);
      if (poissonUpper(p.kills.length, Math.max(rest, 0.25) * Math.max(1, p.matches.size)) * people.length > STORY_CHANCE) continue;
      standouts.push(p);
    }
  }
  for (const p of standouts) {
    yield;
    const ks = p.kills;
    const why: string[] = [];
    const params: Record<string, number | string> = { player: p.name, team: teamName(p.team), kills: ks.length, deaths: p.deaths, matches: p.matches.size };
    let place: InsightPlace | null = null;
    // From one spot?
    const from = ks.filter((k) => k.from);
    const spot = clusters(from, (k) => [k.from![0], k.from![2]], near, 3)[0];
    const spotPlace = spot ? tightPlace(spot.map((k) => k.from!), spotUpm, 1) : null;
    const inSpot = spotPlace ? from.filter((k) => inPlace(spotPlace, k.from![0], k.from![2])) : [];
    if (spotPlace && inSpot.length >= Math.max(3, ks.length * 0.5)) {
      place = spotPlace;
      params.spotKills = inSpot.length;
      params.spotMetres = Math.round(metres(place.radius * 2, upm));
      why.push('spot');
    }
    // From far away?
    const dist = ks.map((k) => k.distance).filter((d): d is number => d !== null && d > 0);
    const md = median(dist);
    if (dist.length >= 3 && md >= 1.5 * matchDist && md >= 200) {
      params.distMetres = Math.round(md);
      params.allDistMetres = Math.round(matchDist);
      why.push('far');
    }
    // In what?
    const byVehicle = new Map<string, number>();
    for (const k of ks) {
      const s = killOf.get(k)!;
      const v = s.drives.get(k.killerTrack ?? -1);
      if (v) byVehicle.set(v, (byVehicle.get(v) ?? 0) + 1);
    }
    const topV = [...byVehicle].sort((a, b) => b[1] - a[1])[0];
    if (topV && topV[1] >= Math.max(2, ks.length * 0.6)) {
      params.vehicle = topV[0];
      params.vehicleKills = topV[1];
      why.push('vehicle');
    }
    const kind = multi ? 'playerMany' : 'player';
    const ins = base(kind, `player:${p.name}`, params, 0.92);
    ins.variant = why.join('+') || undefined;
    ins.evidence = { kills: ks.length, deaths: p.deaths, ...(params.spotKills !== undefined ? { spotKills: params.spotKills } : {}) };
    ins.claims = [
      { what: 'kills', value: ks.length, ...tracksOf(p.tracks), ...(multi ? {} : { match: 0 }) },
      { what: 'deaths', value: p.deaths, ...tracksOf(p.tracks), ...(multi ? {} : { match: 0 }) },
      ...(place
        ? [{ what: 'kills' as const, value: Number(params.spotKills), ...tracksOf(p.tracks), ...(place.hull ? { hull: place.hull } : { circle: [place.x, place.z, place.radius] as [number, number, number] }), ...(multi ? {} : { match: 0 }) }]
        : []),
    ];
    ins.moments = ks.map((k) => momentOf(k, killOf.get(k)!, 'killer'));
    ins.place = place;
    ins.subject = { person: p.name, team: teamName(p.team) };
    ins.filters = [];
    insights.push(ins);
  }

  // ---- Spots that paid off (kills from there, few losses there) and spots that cost (losses, few kills).
  // A spot is the hull drawn on the map; what is counted is what lies in that hull, nothing else.
  const allKills = stories.flatMap((s) => s.kills);
  const allLosses = stories.flatMap((s) => s.losses);
  const minKills = multi ? Math.max(8, Math.round(allKills.length * 0.01)) : 4;
  const spotOut: Insight[] = [];
  const seen: InsightPlace[] = [];
  const overlaps = (pl: InsightPlace) => seen.some((q) => Math.hypot(q.x - pl.x, q.z - pl.z) < (q.radius + pl.radius) * 0.6);
  const byMatchOf = (ks: CastKill[]) => {
    const m = new Map<number, number>();
    for (const k of ks) m.set(killOf.get(k)!.m, (m.get(killOf.get(k)!.m) ?? 0) + 1);
    return m;
  };
  const spread = (ks: CastKill[]) => {
    const m = byMatchOf(ks);
    return !multi || (m.size >= 2 && Math.max(...m.values()) <= 0.6 * ks.length);
  };
  const where = (pl: InsightPlace) => (pl.hull ? { hull: pl.hull } : { circle: [pl.x, pl.z, pl.radius] as [number, number, number] });
  // Of very many kills the detectors read the places better, match by match and off the frames (`contrast.ts`).
  const told = allKills.length > SPOT_KILLS ? [] : [...new Set(allKills.map((k) => k.killerTeam).filter((t) => t >= 0))];
  for (const side of told) {
    const sideName = teamName(side);
    const fromSide = allKills.filter((k) => k.from && k.killerTeam === side && k.victimTeam !== side && k.victim >= 0);
    yield;
    // How often the side wins its duels elsewhere: a spot must do better than that, over every spot looked at.
    const sideLost = allLosses.filter((k) => k.victimTeam === side).length;
    const spots = clusters(fromSide, (k) => [k.from![0], k.from![2]], near, minKills).slice(0, 4);
    // The busiest spots are picked for their hits, so every place as big as this one, of both kinds and sides, was looked at.
    const looked = (events: number) => (4 * (fromSide.length + sideLost)) / events;
    const rare = (hits: number, misses: number, allHits: number, allMisses: number) =>
      hits / (hits + misses) > allHits / (allHits + allMisses) && fisher(hits, misses, Math.max(0, allHits - hits), Math.max(0, allMisses - misses)) * looked(hits + misses) < STORY_CHANCE;
    for (const c of spots) {
      yield;
      const pl = tightPlace(c.map((k) => k.from!), spotUpm, 1);
      if (!pl || overlaps(pl)) continue;
      const kills = fromSide.filter((k) => inPlace(pl, k.from![0], k.from![2]));
      const losses = allLosses.filter((k) => k.victimTeam === side && inPlace(pl, k.x, k.z));
      if (kills.length < minKills || !spread(kills) || kills.length < 2 * losses.length + 2) continue;
      if (!rare(kills.length, losses.length, fromSide.length, sideLost)) continue;
      seen.push(pl);
      const shooters = new Set(kills.map((k) => `${killOf.get(k)!.m}:${k.killer}`)).size;
      const ins = base(multi ? 'spotMany' : 'spot', `spot:${side}:${Math.round(pl.x)}:${Math.round(pl.z)}`, {
        team: sideName, kills: kills.length, losses: losses.length, players: shooters, sizeMetres: Math.round(metres(pl.radius * 2, upm)), matches: byMatchOf(kills).size, allMatches: stories.length,
        distMetres: Math.round(median(kills.map((k) => k.distance ?? NaN).filter((d) => d > 0)) || 0),
      }, 0.88 * Math.min(1, kills.length / (minKills * 3) + 0.5));
      ins.place = pl;
      ins.evidence = { kills: kills.length, losses: losses.length, players: shooters };
      ins.claims = [
        { what: 'kills', value: kills.length, team: side, ...where(pl), ...(multi ? {} : { match: 0 }), againstOther: true },
        { what: 'deaths', value: losses.length, team: side, ...where(pl), ...(multi ? {} : { match: 0 }) },
      ];
      ins.moments = kills.map((k) => momentOf(k, killOf.get(k)!, 'killer'));
      ins.subject = { team: sideName };
      spotOut.push(ins);
    }
    // Where this side lost most and hit back least.
    const lostSide = allLosses.filter((k) => k.victimTeam === side);
    const holes = clusters(lostSide, (k) => [k.x, k.z], near, minKills).slice(0, 3);
    for (const c of holes) {
      yield;
      const pl = tightPlace(c.map((k) => [k.x, k.y, k.z]), spotUpm, 1);
      if (!pl || overlaps(pl)) continue;
      const losses = lostSide.filter((k) => inPlace(pl, k.x, k.z));
      const hits = fromSide.filter((k) => inPlace(pl, k.from![0], k.from![2]));
      if (losses.length < minKills || !spread(losses) || losses.length < 2 * hits.length + 2) continue;
      if (!rare(losses.length, hits.length, sideLost, fromSide.length)) continue;
      seen.push(pl);
      const ins = base(multi ? 'trapMany' : 'trap', `trap:${side}:${Math.round(pl.x)}:${Math.round(pl.z)}`, {
        team: sideName, losses: losses.length, kills: hits.length, sizeMetres: Math.round(metres(pl.radius * 2, upm)), matches: byMatchOf(losses).size, allMatches: stories.length,
        distMetres: Math.round(median(losses.map((k) => k.distance ?? NaN).filter((d) => d > 0)) || 0),
      }, 0.86 * Math.min(1, losses.length / (minKills * 3) + 0.5));
      ins.place = pl;
      ins.evidence = { losses: losses.length, kills: hits.length };
      ins.claims = [
        { what: 'deaths', value: losses.length, team: side, ...where(pl), ...(multi ? {} : { match: 0 }) },
        { what: 'kills', value: hits.length, team: side, ...where(pl), ...(multi ? {} : { match: 0 }), againstOther: true },
      ];
      ins.moments = losses.map((k) => momentOf(k, killOf.get(k)!));
      ins.subject = { team: sideName };
      spotOut.push(ins);
    }
  }
  const size = (i: Insight) => Number(i.evidence.kills) + Number(i.evidence.losses);
  spotOut.sort((a, b) => b.strength - a.strength || size(b) - size(a));
  insights.push(...spotOut.slice(0, multi ? 4 : 3));

  // ---- Balance, over several matches: a side that wins too often, a vehicle far above or below the rest.
  if (stories.length >= 3) {
    const decided = stories.filter((s) => s.winner >= 0);
    const wins = new Map<string, { n: number; team: number; ms: number[] }>();
    for (const s of decided) {
      const k = teamName(s.winner);
      const w = wins.get(k) ?? { n: 0, team: s.winner, ms: [] };
      w.n++;
      w.ms.push(s.m);
      wins.set(k, w);
    }
    const top = [...wins].sort((a, b) => b[1].n - a[1].n)[0];
    // A side that wins about as often as the other is what everyone expects: no finding.
    if (top && decided.length >= 5 && 2 * binomUpper(top[1].n, decided.length, 0.5) < STORY_CHANCE) {
      const n = decided.length;
      const k = top[1].n;
      const p = binomUpper(k, n, 0.5);
      const ins = base('sides', 'sides', { team: top[0], wins: k, matches: n, winPct: k / n }, 0.95);
      ins.variant = 'clear';
      ins.evidence = { wins: k, matches: n, p: Math.round(p * 1000) / 1000 };
      ins.claims = [{ what: 'wins', value: k, team: top[1].team, matches: decided.map((s) => s.m) }];
      ins.subject = { team: top[0] };
      insights.push(ins);
    }
    // Vehicles: kills a life, players' lives only.
    const lives = new Map<string, { lives: number; kills: number; tracks: number[]; players: Set<string>; domain: string }>();
    // A carrier's planes and a ship's torpedoes are no lives of the ship.
    const sent = sentOut(ds);
    for (const s of stories) {
      yield;
      const own = new Map<number, number>();
      for (const k of s.kills) if (k.killerTrack !== undefined && k.killerTrack >= 0 && k.victim >= 0 && k.victimTeam !== k.killerTeam) own.set(k.killerTrack, (own.get(k.killerTrack) ?? 0) + 1);
      for (const pl of s.src.players) {
        for (const u of pl.units.map((x) => s.src.units.units[x])) {
          if (u.kind !== 'player') continue;
          u.persons.forEach((q) => {
            if (sent?.[q]) return;
            const v = s.drives.get(q);
            if (!v) return;
            const e = lives.get(v) ?? { lives: 0, kills: 0, tracks: [], players: new Set(), domain: domainOf(ds, q) };
            e.lives++;
            e.kills += own.get(q) ?? 0;
            e.tracks.push(q * SPAN + s.m);
            e.players.add(pl.name);
            lives.set(v, e);
          });
        }
      }
    }
    // Against its like: that aircraft destroy fewer tanks than tanks do is no news.
    const all = new Map<string, { lives: number; kills: number }>();
    for (const e of lives.values()) {
      const t = all.get(e.domain) ?? { lives: 0, kills: 0 };
      t.lives += e.lives;
      t.kills += e.kills;
      all.set(e.domain, t);
    }
    const found: Insight[] = [];
    const asked = [...lives].filter(([, e]) => e.lives >= 10 && e.players.size >= 3).length;
    for (const [v, e] of lives) {
      if (e.lives < 10 || e.players.size < 3) continue;
      const restLives = all.get(e.domain)!.lives - e.lives;
      const restKills = all.get(e.domain)!.kills - e.kills;
      if (restLives <= 0 || restKills <= 0) continue;
      const rate = e.kills / e.lives;
      const rest = restKills / restLives;
      const expected = rest * e.lives;
      const strong = rate >= 1.6 * rest && poissonUpper(e.kills, expected) * asked < 0.01;
      const weak = rate <= 0.5 * rest && e.lives >= 15 && poissonLower(e.kills, expected) * asked < 0.01;
      if (!strong && !weak) continue;
      const ins = base(strong ? 'vehicleStrong' : 'vehicleWeak', `vehicle:${v}`, { vehicle: v, kills: e.kills, lives: e.lives, perLife: Math.round(rate * 100) / 100, restPerLife: Math.round(rest * 100) / 100, players: e.players.size }, strong ? 0.85 : 0.75);
      ins.evidence = { kills: e.kills, lives: e.lives, players: e.players.size };
      ins.claims = [{ what: 'kills', value: e.kills, ...tracksOf(e.tracks), againstOther: true, victimNamed: true }];
      found.push(ins);
    }
    found.sort((a, b) => Number(b.evidence.lives) - Number(a.evidence.lives));
    insights.push(...found.slice(0, 4));
  }
  return { insights, matches, duels };
}

/** The numbers a claim says, for a test: `claims` of each finding. */
export type { InsightClaim };
