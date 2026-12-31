/**
 * Plan against what happened: a round's replay laid over the plan it was
 * played to. Each figure of the plan is matched to a unit of the replay (by
 * the mission's unit and group names where the mission named them, by the
 * player or vehicle otherwise, else by kind and where it started), and then
 * compared with it:
 *
 * - its route: where the real track left the planned path, how far and for
 *   how long;
 * - its timing: each waypoint reached early or late (seconds), or never;
 * - its engagements: whether the planned target died, when and by whom where
 *   the replay says, whether the attacker came within reach, and whether the
 *   target was where the plan put it;
 * - its fate: where it was lost, against where the plan had it then;
 * - its group's formation: held, or broken (when, by whom, how far);
 * - the side's objectives: reached, never reached, lost; its expected
 *   contact: whether the enemy really was there, and losses where none was
 *   expected.
 *
 * Every finding is a fact of the data with the numbers it rests on, and says
 * which kind it is: "the plan did not survive contact" (the unit was lost,
 * the target was elsewhere, the timing asked more than the unit's top speed,
 * a ground route that had no way through), "the plan was not followed" (left
 * the route, late though it could have made it, never came near its target),
 * or "the data does not say why" (stood still short of a waypoint). No cause
 * is made up: what the data cannot show is said as such.
 *
 * Pure: the plan, the replay (a dataset) and the plan's debrief settings in,
 * the comparison out. Times are the plan's seconds (the replay's minus the
 * debrief's offset); positions world units, as the board and the replay share.
 */

import type { Dataset } from '../state/types';
import { CANON, eventKindOf } from '../data/canonical';
import { deathsOf, inMatch } from '../data/deaths';
import { matchOfSession } from '../data/matchRows';
import { acmiKills } from './acmiKills';
import { posesAt, playbackAt, routeOf, type Plan, type PlanFigure, type Vec3 } from './plan';
import { arrivals, planTimings, stepStart, topSpeed, unitsPerMetre } from './timing';
import { moveClassOf } from './speeds';
import type { PlanDebrief, MatchHow } from './debriefModel';
import { figureFor } from '../figures/match';
import type { PlanTask } from './tasks';
import { sideOf } from './teams';
import { cell } from '../data/packed';

// ---------------------------------------------------------------------------
// The replay's units

export interface ReplayUnit {
  /** The replay's own name for it (its person label): what a match keeps. */
  key: string;
  /** Names it goes by in the replay: its pilot or player, its unit name, its group, its type. */
  pilot: string;
  group: string;
  type: string;
  team: string;
  /** Its track, by time (the replay's seconds), positions world units; position rows only. */
  t: Float64Array;
  x: Float32Array;
  y: Float32Array;
  z: Float32Array;
  /** When it was lost (the replay's seconds), or null. */
  death: number | null;
  /** Kills the replay gives it, and who killed it, where the replay says (other units' keys or names). */
  kills: { t: number; victim: string }[];
  killedBy: string | null;
  /** How the replay knows who: it says so (a kill event, a killer column), or it was worked out from the tracks (`acmiKills.ts`). */
  killedHow: 'recorded' | 'tracks' | null;
  /** Fire and launch events it made, by time. */
  fired: number[];
}

export interface ReplaySession {
  index: number;
  label: string;
  start: number;
  end: number;
}

/** The matches of a replay (its sessions); one for a replay that has none. */
export function replaySessions(d: Dataset): ReplaySession[] {
  if (!d.sessionId || !d.sessionLabels.length) return [{ index: -1, label: '', start: d.timeRange[0], end: d.timeRange[1] }];
  return d.sessionLabels.map((label, index) => ({
    index,
    label,
    start: d.sessionStart?.[index] ?? d.timeRange[0],
    end: d.sessionEnd?.[index] ?? d.timeRange[1],
  }));
}

/** Column names by what they hold, the likelier first (Tacview: Pilot, Group, Name the model, Type the kind). */
const PILOT = ['pilot', 'player', 'playername', 'unitname', 'callsign', 'unit', 'crew'];
const GROUP = ['group', 'groupname', 'squad', 'squadname', 'flight', 'platoon'];
const TYPE = ['vehicle', 'vehiclename', 'aircraft', 'tank', 'ship', 'unittype', 'name', 'type', 'kind'];
const OTHER = /^(other|other.?player|other.?name|victim|victim.?name|target|target.?name|opponent)$/i;
const KILLER = /^(killer|killer.?name|killed.?by|attacker|shooter)$/i;
/** Tacview's kinds that are no unit: weapons, shells, chaff, beacons. */
const NOT_UNIT = /^(Weapon|Projectile|Misc|Navaid|Shrapnel)\b/i;

/** A replay's units in one match (`session` -1: all of it): each a track, its names, its fate. */
export function replayUnits(d: Dataset, session = -1): ReplayUnit[] {
  if (!d.personId || !d.time) return [];
  const cats = d.attrs.filter((a) => a.kind === 'category' && a.categories);
  const colKey = (n: string) => n.trim().toLowerCase().replace(/[^a-z]/g, '');
  const pick = (names: string[]) => names.map((n) => cats.find((a) => colKey(a.name) === n)).filter((a): a is (typeof cats)[number] => !!a);
  const pilotCols = pick(PILOT);
  const groupCols = pick(GROUP);
  const typeCols = pick(TYPE);
  const kindCol = cats.find((a) => a.name === 'Type') ?? null;
  const killer = cats.find((a) => KILLER.test(a.name.trim())) ?? null;
  const other = cats.find((a) => OTHER.test(a.name.trim())) ?? null;
  const ev = d.attrs.find((a) => a.name === CANON.event && a.categories) ?? cats.find((a) => /^events?$/i.test(a.name.trim())) ?? null;
  const kinds = ev ? ev.categories!.map((c) => (ev.name === CANON.event ? c : eventKindOf(c))) : null;
  const persons = d.personLabels.length;
  const rows: number[][] = Array.from({ length: persons }, () => []);
  const kills: { t: number; victim: string }[][] = Array.from({ length: persons }, () => []);
  const fired: number[][] = Array.from({ length: persons }, () => []);
  const killedBy = new Map<string, { t: number; by: string }>();
  /** The first death event of each, for data that has no alive or health column to say so (`deaths.ts`). */
  const deathEvent: Record<number, number> = {};
  const time = d.time;
  for (let i = 0; i < d.count; i++) {
    if (session >= 0 && d.sessionId && d.sessionId[i] !== session) continue;
    const p = d.personId[i];
    const k = kinds ? kinds[cell(ev!, i)] : 'position';
    if (k === 'position' || k === undefined) rows[p].push(i);
    else if (k === 'kill') {
      const victim = other ? (other.categories![cell(other, i)] ?? '') : '';
      kills[p].push({ t: time[i], victim });
      if (victim) killedBy.set(victim, { t: time[i], by: d.personLabels[p] });
    } else if (k === 'death' || k === 'destroyed') {
      if (!(p in deathEvent)) deathEvent[p] = time[i];
      if (!killer) continue;
      const by = (killer.categories![cell(killer, i)] ?? '').trim();
      if (by && !/^(nan|null|none|-)$/i.test(by)) killedBy.set(d.personLabels[p], { t: time[i], by });
    } else if (k === 'fire' || k === 'launch') fired[p].push(time[i]);
  }
  const deaths = deathsOf(d);
  const match = matchOfSession(d, session);
  const textOf = (cols: typeof cats, rs: number[]) => {
    for (const c of cols)
      for (const r of rs.length > 50 ? [rs[0], rs[rs.length >> 1], rs[rs.length - 1]] : rs) {
        const v = (c.categories![cell(c, r)] ?? '').trim();
        if (v && !/^(nan|null|none|-)$/i.test(v)) return v;
      }
    return '';
  };
  const out: ReplayUnit[] = [];
  for (let p = 0; p < persons; p++) {
    const rs = rows[p];
    if (rs.length < 1) continue;
    rs.sort((a, b) => time[a] - time[b]);
    const t0 = time[rs[0]];
    const t1 = time[rs[rs.length - 1]];
    let death: number | null = null;
    if (deaths.any)
      for (let k = deaths.start[p]; k < deaths.start[p + 1]; k++) {
        if (!inMatch(deaths, k, match)) continue;
        const f = deaths.from[k];
        if (f >= t0 - 1 && f <= t1 + 30) {
          death = f;
          break;
        }
      }
    if (death === null && p in deathEvent && deathEvent[p] >= t0 - 1) death = deathEvent[p];
    const key = d.personLabels[p];
    const pilot = textOf(pilotCols, rs);
    if (kindCol && NOT_UNIT.test(textOf([kindCol], rs))) continue;
    out.push({
      key,
      pilot,
      group: textOf(groupCols, rs),
      type: textOf(typeCols, rs),
      team: d.teamId ? (d.teamLabels[d.teamId[rs[0]]] ?? '') : '',
      t: Float64Array.from(rs, (r) => time[r]),
      x: Float32Array.from(rs, (r) => d.px[r]),
      y: Float32Array.from(rs, (r) => (d.pyTrue ?? d.py)[r]),
      z: Float32Array.from(rs, (r) => d.pz[r]),
      death,
      kills: kills[p],
      killedBy: (killedBy.get(key) ?? (pilot ? killedBy.get(pilot) : undefined))?.by ?? null,
      killedHow: null,
      fired: fired[p],
    });
  }
  // A raw Tacview recording says nothing of who: worked out from the weapons' tracks.
  const worked = acmiKills(d, session);
  if (worked) {
    const byKey = new Map(out.map((u) => [u.key, u]));
    for (const k of worked) {
      const victim = byKey.get(d.personLabels[k.victim]);
      const by = d.personLabels[k.by];
      if (victim && !victim.killedBy) {
        victim.killedBy = by;
        victim.killedHow = 'tracks';
      }
      byKey.get(by)?.kills.push({ t: k.t, victim: d.personLabels[k.victim] });
    }
  }
  // A killer named by name (OCAP's Killer, a converter's Shooter) is the unit of that name or label.
  const named = new Map<string, string>();
  for (const u of out) {
    named.set(u.key, u.key);
    if (u.pilot && !named.has(u.pilot)) named.set(u.pilot, u.key);
  }
  for (const u of out)
    if (u.killedBy && !u.killedHow) {
      u.killedBy = named.get(u.killedBy) ?? u.killedBy;
      u.killedHow = 'recorded';
    }
  for (const u of out) for (const k of u.kills) k.victim = named.get(k.victim) ?? k.victim;
  return out;
}

/** Where a unit is at `t` (the replay's seconds): between its samples; null before its first or after its last. */
export function unitAt(u: ReplayUnit, t: number): Vec3 | null {
  const n = u.t.length;
  if (!n || t < u.t[0] - 1e-6 || t > u.t[n - 1] + 1e-6) return null;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (u.t[m] <= t) lo = m;
    else hi = m;
  }
  const dt = u.t[hi] - u.t[lo];
  const k = dt > 0 ? Math.max(0, Math.min(1, (t - u.t[lo]) / dt)) : 0;
  return { x: u.x[lo] + (u.x[hi] - u.x[lo]) * k, y: u.y[lo] + (u.y[hi] - u.y[lo]) * k, z: u.z[lo] + (u.z[hi] - u.z[lo]) * k };
}

// ---------------------------------------------------------------------------
// Matching

/** A side's name the same way in plan and replay: blue, red, green, or the name itself. */
export function sideWord(s: string): string {
  const v = s.trim().toLowerCase();
  if (/^(blue|allies|allied|blufor|west|nato|usa?|army ?1|team ?1|1|friendly|friendlies)$/.test(v)) return 'blue';
  if (/^(red|enemies|enemy|axis|opfor|east|army ?2|team ?2|2|hostile)$/.test(v)) return 'red';
  if (/^(green|indep|independent|guer|resistance|neutral|neutrals)$/.test(v)) return 'green';
  return v;
}

const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '');

/** A plan figure that stands for a unit (not a place, a note or a thrown thing). */
export function isUnitFigure(plan: Plan, f: PlanFigure): boolean {
  if (plan.mission?.placesLayer && f.layer === plan.mission.placesLayer) return false;
  return moveClassOf(f.kind) !== null || /static|structure|sam|radar|gun/i.test(f.kind);
}

export interface MatchSuggestion {
  units: Record<string, string>;
  how: Record<string, MatchHow>;
}

/**
 * Which replay unit each plan figure is: the mission's unit name in the
 * replay's pilot or unit name (DCS's Tacview names AI units so), the
 * mission's group name with the unit's place in its group, the figure's name
 * as a player's, else the same side and kind nearest to where it started.
 * Each unit is given once; the user's own picks (`keep`) stay.
 */
export function suggestMatches(plan: Plan, units: ReplayUnit[], offset: number, keep: PlanDebrief | null = null): MatchSuggestion {
  const figs = plan.figures.filter((f) => isUnitFigure(plan, f));
  const taken = new Set<string>();
  const out: MatchSuggestion = { units: {}, how: {} };
  if (keep)
    for (const [fid, key] of Object.entries(keep.units))
      if (keep.how?.[fid] === 'hand' && figs.some((f) => f.id === fid)) {
        out.units[fid] = key;
        out.how[fid] = 'hand';
        if (key) taken.add(key);
      }
  // Names first, whichever side the game gave them this time: they say which replay side each plan team is.
  const named = new Map<string, ReplayUnit>();
  for (const u of units) for (const n of [norm(u.pilot), norm(u.key)]) if (n && !named.has(n)) named.set(n, u);
  const teamOf = playedAs(plan, units, figs.map((f) => [f, (out.units[f.id] && units.find((u) => u.key === out.units[f.id])) || named.get(norm(f.label))]));
  const groupOf = new Map<string, { name: string; index: number }>();
  for (const g of plan.mission?.groups ?? []) g.units.forEach((u, i) => groupOf.set(u.figure, { name: g.name, index: i }));
  // Units of a group in the replay, in the order they appear (lead first in DCS).
  const byGroup = new Map<string, ReplayUnit[]>();
  for (const u of units) {
    if (!u.group) continue;
    const k = norm(u.group);
    if (!byGroup.has(k)) byGroup.set(k, []);
    byGroup.get(k)!.push(u);
  }
  for (const l of byGroup.values()) l.sort((a, b) => a.t[0] - b.t[0] || a.key.localeCompare(b.key, undefined, { numeric: true }));
  const pairs: { f: PlanFigure; u: ReplayUnit; score: number; how: MatchHow }[] = [];
  const upm = unitsPerMetre(plan);
  for (const f of figs) {
    if (out.how[f.id] === 'hand') continue;
    const label = norm(f.label);
    const side = teamOf.get(f.team) ?? '';
    const g = groupOf.get(f.id);
    const start = posesAt(plan, 0, 0).get(f.id);
    for (const u of units) {
      const sameSide = !u.team || !side || sideWord(u.team) === side;
      const same = !!label && (norm(u.pilot) === label || norm(u.key) === label);
      if (!sameSide && !same) continue;
      let score = 0;
      let how: MatchHow = 'place';
      if (same) {
        score = sameSide ? 100 : 95;
        how = 'unit';
      } else if (g && u.group && norm(u.group) === norm(g.name)) {
        const list = byGroup.get(norm(u.group)) ?? [];
        score = list.indexOf(u) === g.index ? 85 : 70;
        how = 'group';
      } else if (label.length >= 3 && u.pilot && (norm(u.pilot).includes(label) || label.includes(norm(u.pilot)))) {
        score = 60;
        how = 'player';
      } else if (start) {
        const p = unitAt(u, u.t[0]);
        if (!p) continue;
        const dist = Math.hypot(p.x - start.x, p.z - start.z) / upm;
        const reach = REACH[classOf(f.kind)] * 3;
        if (dist > reach) continue;
        const kindMatch = u.type && figureFor([u.type], []) === f.kind;
        score = 40 - (dist / reach) * 20 + (kindMatch ? 10 : 0);
        how = kindMatch ? 'type' : 'place';
      }
      if (score > 0) pairs.push({ f, u, score, how });
    }
  }
  pairs.sort((a, b) => b.score - a.score);
  for (const p of pairs) {
    if (p.f.id in out.units || taken.has(p.u.key)) continue;
    out.units[p.f.id] = p.u.key;
    out.how[p.f.id] = p.how;
    taken.add(p.u.key);
  }
  void offset;
  return out;
}

// ---------------------------------------------------------------------------
// The comparison

type Cls = 'air' | 'heli' | 'ground' | 'infantry' | 'sea' | 'other';
/** Metres within which a unit counts as at a place (a waypoint, an objective, its target's reach). */
const REACH: Record<Cls, number> = { air: 2500, heli: 400, ground: 80, infantry: 20, sea: 600, other: 100 };
/** Metres off the planned path that still count as on it. */
const OFF_ROUTE: Record<Cls, number> = { air: 4000, heli: 600, ground: 120, infantry: 40, sea: 1500, other: 150 };
/** Metres a unit's weapons reach, roughly: whether it came close enough to engage. */
const ENGAGE: Record<Cls, number> = { air: 20000, heli: 6000, ground: 3000, infantry: 400, sea: 15000, other: 2000 };

function classOf(kind: string): Cls {
  const c = moveClassOf(kind);
  return c === 'air' || c === 'heli' || c === 'ground' || c === 'infantry' || c === 'sea' ? c : 'other';
}

export type Verdict = 'ok' | 'plan' | 'exec' | 'unclear';

/** One finding, in the board's words (`planDebrief.why.<code>`), with what it rests on. */
export interface Finding {
  kind: Verdict;
  code: string;
  /** When it happened, plan seconds; null for the whole round. */
  t: number | null;
  values: Record<string, string | number>;
}

export interface WaypointResult {
  step: number;
  point: number;
  at: Vec3;
  /** Plan seconds it was to be reached. */
  planned: number;
  /** Plan seconds it was reached, or null: never. */
  reached: number | null;
  /** Closest it came (world units), and when. */
  closest: number;
  closestAt: number | null;
}

export interface UnitResult {
  figure: string;
  label: string;
  team: string;
  unit: string | null;
  how: MatchHow | null;
  waypoints: WaypointResult[];
  /** Spans the track was off the planned path (plan seconds), the most it was off (world units), the share of its time. */
  offRoute: { from: number; to: number; most: number }[];
  offShare: number;
  death: { t: number; at: Vec3; planned: Vec3 | null; off: number; before: number | null; killer: string | null; killerHow: ReplayUnit['killedHow']; inExpected: boolean } | null;
  kills: { t: number; victim: string }[];
  findings: Finding[];
  verdict: Verdict;
}

export interface EngagementResult {
  task: string;
  kind: string;
  label: string;
  team: string;
  attackers: string[];
  /** Plan seconds the attack was due, and its end. */
  from: number;
  to: number;
  targets: { key: string; name: string; died: number | null; by: string | null; misplaced: number | null }[];
  /** Closest any attacker came to a target (world units), null when none could be measured. */
  closest: number | null;
  findings: Finding[];
  verdict: Verdict;
}

export interface ObjectiveResult {
  id: string;
  label: string;
  team: string;
  at: Vec3;
  planned: number | null;
  reached: number | null;
  by: string | null;
  /** At the end of the round: held by the side, taken by another, or nobody there. */
  end: 'held' | 'lost' | 'empty';
  verdict: Verdict;
}

export interface FormationResult {
  group: string;
  label: string;
  members: string[];
  held: boolean;
  /** The share of the time it kept its shape. */
  share: number;
  broken: { t: number; member: string; off: number } | null;
}

export interface ContactResult {
  area: string;
  label: string;
  team: string;
  /** Whether the enemy was in it, first when and who. */
  enemy: { t: number; who: string } | null;
  /** Whether the side's planned paths went through it. */
  routedThrough: boolean;
  losses: number;
}

export interface StepResult {
  step: number;
  name: string;
  units: number;
  onTime: number;
  late: number;
  never: number;
  offRoute: number;
  lost: number;
  verdict: Verdict;
}

export interface DebriefResult {
  units: UnitResult[];
  engagements: EngagementResult[];
  objectives: ObjectiveResult[];
  formations: FormationResult[];
  contacts: ContactResult[];
  /** Losses of the plan's sides outside every expected contact area of theirs. */
  unexpected: { figure: string; label: string; t: number }[];
  steps: StepResult[];
  /** Plan seconds the comparison covers. */
  end: number;
  /** Units of the replay no figure stands for, per side. */
  unmatched: number;
}

const dist2 = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.hypot(a.x - b.x, a.z - b.z);

/** Distance (x/z) from p to a polyline. */
function toPath(p: { x: number; z: number }, path: Vec3[]): number {
  if (!path.length) return Infinity;
  if (path.length === 1) return dist2(p, path[0]);
  let best = Infinity;
  for (let i = 0; i + 1 < path.length; i++) {
    const a = path[i];
    const b = path[i + 1];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const l2 = dx * dx + dz * dz;
    const k = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / l2)) : 0;
    best = Math.min(best, Math.hypot(p.x - a.x - dx * k, p.z - a.z - dz * k));
  }
  return best;
}

/** A path with the points that add nothing (within `tol` of the straight line) left out. */
function thin(pts: Vec3[], tol: number): Vec3[] {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let far = -1;
    let fd = tol;
    for (let i = a + 1; i < b; i++) {
      const d = toPath(pts[i], [pts[a], pts[b]]);
      if (d > fd) {
        fd = d;
        far = i;
      }
    }
    if (far >= 0) {
      keep[far] = 1;
      stack.push([a, far], [far, b]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

const ENGAGE_KINDS = new Set(['attack', 'strike', 'intercept', 'cas', 'sead', 'suppress', 'sweep']);
const HOLD_KINDS = new Set(['seize', 'secure', 'defend', 'hold', 'guard', 'block']);

/** Where each figure was to be over the plan: samples every `dt` plan seconds, from 0 to `end`. */
function plannedTracks(plan: Plan, figures: PlanFigure[], end: number, dt: number): Map<string, (Vec3 | null)[]> {
  const out = new Map<string, (Vec3 | null)[]>(figures.map((f) => [f.id, []]));
  for (let t = 0; t <= end + 1e-6; t += dt) {
    const at = playbackAt(plan, t);
    const poses = posesAt(plan, at.step, at.u);
    for (const f of figures) {
      const p = poses.get(f.id);
      out.get(f.id)!.push(p ? { x: p.x, y: p.y, z: p.z } : null);
    }
  }
  return out;
}

/**
 * The comparison of a plan with a replay's units, by the plan's debrief
 * settings (`offset`: the replay's seconds at the plan's 0:00; `units`: the
 * matches).
 */
export function compareDebrief(plan: Plan, units: ReplayUnit[], deb: PlanDebrief): DebriefResult {
  const upm = unitsPerMetre(plan);
  const off = deb.offset;
  const byKey = new Map(units.map((u) => [u.key, u]));
  const figs = plan.figures.filter((f) => isUnitFigure(plan, f));
  const matched = new Map<string, ReplayUnit>();
  for (const f of figs) {
    const u = byKey.get(deb.units[f.id] ?? '');
    if (u) matched.set(f.id, u);
  }
  const figOfKey = new Map([...matched].map(([fid, u]) => [u.key, fid]));
  const label = (key: string | null) => {
    if (!key) return '';
    const fid = figOfKey.get(key);
    const f = fid ? plan.figures.find((x) => x.id === fid) : undefined;
    const u = byKey.get(key);
    return f?.label || u?.pilot || key;
  };
  // The plan's length, and the round's (as far as the replay's matched units go).
  const planEnd = playbackAt(plan, Infinity).total;
  let replayEnd = planEnd;
  for (const u of matched.values()) replayEnd = Math.max(replayEnd, u.t[u.t.length - 1] - off);
  const end = Math.max(planEnd, Math.min(replayEnd, planEnd * 1.5 + 600));
  const dt = Math.max(1, end / 900);
  const planned = plannedTracks(plan, figs, end, dt);
  const plannedAt = (fid: string, t: number): Vec3 | null => {
    const l = planned.get(fid);
    if (!l?.length) return null;
    return l[Math.max(0, Math.min(l.length - 1, Math.round(t / dt)))];
  };
  const realAt = (u: ReplayUnit, t: number) => unitAt(u, t + off);
  const arr = arrivals(plan);
  const timings = planTimings(plan);
  const teamSide = playedAs(plan, units, figs.map((f) => [f, matched.get(f.id)]));
  const expected = plan.areas.filter((a) => a.expected);
  const inExpectedOf = (team: string, p: { x: number; z: number }) => expected.some((a) => a.team === team && dist2(a.centre, p) <= a.radius);

  const results: UnitResult[] = [];
  for (const f of figs) {
    const u = matched.get(f.id) ?? null;
    const cls = classOf(f.kind);
    const reach = (deb.tolerance ?? REACH[cls]) * upm;
    const offTol = (deb.tolerance ? deb.tolerance * 1.5 : OFF_ROUTE[cls]) * upm;
    const findings: Finding[] = [];
    const wps: WaypointResult[] = [];
    const res: UnitResult = { figure: f.id, label: f.label, team: f.team, unit: u?.key ?? null, how: deb.how?.[f.id] ?? (u ? 'hand' : null), waypoints: wps, offRoute: [], offShare: 0, death: null, kills: [], findings, verdict: 'ok' };
    results.push(res);
    const mine = arr.filter((a) => a.figure === f.id);
    if (!u) {
      if (mine.length) findings.push({ kind: 'unclear', code: 'notInReplay', t: null, values: {} });
      res.verdict = mine.length ? 'unclear' : 'ok';
      continue;
    }
    const deathT = u.death !== null ? u.death - off : null;
    const aliveTill = deathT ?? u.t[u.t.length - 1] - off;
    // Waypoints in turn: each first reached after the one before.
    let from = 0;
    for (const a of mine) {
      const w: WaypointResult = { step: a.step, point: a.point, at: a.at, planned: a.atPlan, reached: null, closest: Infinity, closestAt: null };
      for (let k = 0; k < u.t.length; k++) {
        const t = u.t[k] - off;
        if (t < from) continue;
        const d = Math.hypot(u.x[k] - a.at.x, u.z[k] - a.at.z);
        if (d < w.closest) {
          w.closest = d;
          w.closestAt = t;
        }
        if (d <= reach) {
          w.reached = t;
          break;
        }
      }
      if (w.reached !== null) from = w.reached;
      wps.push(w);
    }
    // Off the planned path (all of it, the way it goes), while alive and within the plan.
    const path = thin((planned.get(f.id) ?? []).filter((p): p is Vec3 => !!p), Math.max(1, offTol / 20));
    let span: { from: number; to: number; most: number } | null = null;
    let offTime = 0;
    let onTime = 0;
    for (let k = 0; k < u.t.length; k++) {
      const t = u.t[k] - off;
      if (t < 0 || t > Math.min(end, aliveTill)) continue;
      const step = k > 0 ? Math.min(30, u.t[k] - u.t[k - 1]) : 0;
      const d = toPath({ x: u.x[k], z: u.z[k] }, path);
      if (d > offTol) {
        offTime += step;
        if (!span) span = { from: t, to: t, most: d };
        span.to = t;
        span.most = Math.max(span.most, d);
      } else {
        onTime += step;
        if (span) {
          if (span.to - span.from >= 5) res.offRoute.push(span);
          span = null;
        }
      }
    }
    if (span && span.to - span.from >= 5) res.offRoute.push(span);
    res.offShare = offTime + onTime > 0 ? offTime / (offTime + onTime) : 0;
    for (const s of res.offRoute) if (s.most > offTol) findings.push({ kind: 'exec', code: 'offRoute', t: s.from, values: { s: Math.round(s.to - s.from), m: Math.round(s.most / upm) } });
    // Each waypoint: on time, late (could it have made it?), early, never.
    let prevPlanned = 0;
    let prevAt: Vec3 | null = plannedAt(f.id, 0);
    const top = topSpeed(plan, f);
    const lastSeen = u.t[u.t.length - 1] - off;
    for (const w of wps) {
      const legSeconds = w.planned - prevPlanned;
      const slack = Math.max(20, legSeconds * 0.1);
      // The time the plan asked for, where it asked more than the unit's top speed gives (`timing.ts`).
      const route = routeOf(plan, f.id, w.step);
      const asked = route ? timings.get(route.id)?.late.find((l) => l.point === w.point) : undefined;
      const wanted = asked ? stepStart(plan, w.step) + asked.want : null;
      if (w.reached !== null) {
        const late = w.reached - w.planned;
        if (wanted !== null && w.reached - wanted > slack) {
          findings.push({ kind: 'plan', code: 'impossible', t: w.reached, values: { wp: w.point, s: Math.round(w.reached - wanted), fast: Math.round(w.planned - wanted) } });
        } else if (late > slack) {
          // Asked of the unit: the leg's length in the time the plan gave it, against the fastest it goes.
          const legM = prevAt ? Math.hypot(w.at.x - prevAt.x, w.at.z - prevAt.z) / upm : 0;
          const need = legSeconds > 0 ? legM / legSeconds : Infinity;
          if (top && need > top * 1.05) findings.push({ kind: 'plan', code: 'impossible', t: w.reached, values: { wp: w.point, s: Math.round(late), fast: Math.round((legM / top) - legSeconds) } });
          else findings.push({ kind: 'exec', code: 'late', t: w.reached, values: { wp: w.point, s: Math.round(late) } });
        } else if (-late > slack) findings.push({ kind: 'ok', code: 'early', t: w.reached, values: { wp: w.point, s: Math.round(-late) } });
      } else if (deathT !== null && deathT <= w.planned) {
        // Lost before it was due there: the loss says it (below).
      } else if (lastSeen < w.planned) {
        findings.push({ kind: 'unclear', code: 'gone', t: lastSeen, values: { wp: w.point } });
      } else {
        findings.push({ kind: 'exec', code: 'never', t: w.planned, values: { wp: w.point, m: Math.round(w.closest / upm) } });
      }
      prevPlanned = w.planned;
      prevAt = w.at;
    }
    // Stood still a minute or more short of the next waypoint.
    const next = wps.find((w) => w.reached === null);
    if (next && (cls === 'ground' || cls === 'infantry' || cls === 'sea')) {
      let since = -1;
      for (let k = 1; k < u.t.length; k++) {
        const t = u.t[k] - off;
        if (t < 0 || t > aliveTill) continue;
        const v = Math.hypot(u.x[k] - u.x[k - 1], u.z[k] - u.z[k - 1]) / Math.max(1e-3, u.t[k] - u.t[k - 1]) / upm;
        if (v < 0.3) {
          if (since < 0) since = t;
        } else {
          if (since >= 0 && t - since >= 60) {
            const d = Math.hypot(u.x[k] - next.at.x, u.z[k] - next.at.z) / upm;
            // A ground route the router could not lead all the way: the plan asked for a way the ground did not have.
            const blocked = plan.arrows.some((a) => a.figure === f.id && a.step === next.step && a.legs?.length && timings.get(a.id) && a.legs.some((l, i) => l.length && Math.hypot(l[l.length - 1].x - a.points[i + 1]?.x, l[l.length - 1].z - a.points[i + 1]?.z) > reach));
            findings.push({ kind: blocked ? 'plan' : 'unclear', code: blocked ? 'blocked' : 'stopped', t: since, values: { s: Math.round(t - since), wp: next.point, m: Math.round(d) } });
          }
          since = -1;
        }
      }
    }
    // Lost: where, against where the plan had it, before which waypoint, by whom, in expected contact or not.
    if (deathT !== null && deathT <= end) {
      const at = realAt(u, deathT) ?? realAt(u, u.t[u.t.length - 1] - off)!;
      const pl = plannedAt(f.id, deathT);
      const before = wps.find((w) => w.reached === null || w.reached > deathT)?.point ?? null;
      const inExp = inExpectedOf(f.team, at);
      res.death = { t: deathT, at, planned: pl, off: pl ? dist2(at, pl) / upm : 0, before, killer: u.killedBy ? label(u.killedBy) : null, killerHow: u.killedBy ? u.killedHow : null, inExpected: inExp };
      if (before !== null || deathT < planEnd)
        findings.push({ kind: 'plan', code: res.death.killer ? 'lostBy' : 'lost', t: deathT, values: { m: Math.round(res.death.off), wp: before ?? 0, who: res.death.killer ?? '', exp: inExp ? 1 : 0, tracks: res.death.killerHow === 'tracks' ? 1 : 0 } });
    }
    res.kills = u.kills.map((k) => ({ t: k.t - off, victim: label(k.victim) || k.victim }));
    findings.sort((a, b) => (a.t ?? -1) - (b.t ?? -1));
    // The first thing that went otherwise decides: what happened after follows from it.
    res.verdict = findings.find((x) => x.kind !== 'ok')?.kind ?? 'ok';
    if (res.verdict === 'ok' && wps.length && wps.every((w) => w.reached !== null)) findings.push({ kind: 'ok', code: 'onPlan', t: null, values: { n: wps.length } });
  }

  // Engagements: the plan's attacks against who died, when, and how close the attackers came.
  const engagements: EngagementResult[] = [];
  const enemyOf = (team: string) => units.filter((u) => {
    const side = teamSide.get(team) ?? team;
    return u.team && sideWord(u.team) !== side;
  });
  for (const task of plan.tasks ?? []) {
    if (!ENGAGE_KINDS.has(task.kind)) continue;
    const attackers = task.figures.map((id) => matched.get(id)).filter((u): u is ReplayUnit => !!u);
    const { from, to } = taskWindow(plan, task, planEnd, arr);
    const findings: Finding[] = [];
    const targets: EngagementResult['targets'] = [];
    const cls = classOf(plan.figures.find((x) => x.id === task.figures[0])?.kind ?? '');
    const reach = (task.range ?? ENGAGE[cls]) * upm;
    if (task.target) {
      const tu = matched.get(task.target);
      const tf = plan.figures.find((x) => x.id === task.target);
      if (tu) {
        const real = realAt(tu, from) ?? realAt(tu, tu.t[0] - off);
        const pl = plannedAt(task.target, from);
        const misplaced = real && pl ? dist2(real, pl) : null;
        targets.push({ key: tu.key, name: tf?.label || tu.pilot || tu.key, died: tu.death !== null ? tu.death - off : null, by: tu.killedBy ? label(tu.killedBy) : null, misplaced });
      } else if (tf) findings.push({ kind: 'unclear', code: 'targetNotInReplay', t: from, values: { who: tf.label } });
    } else if (task.points?.length) {
      const p = task.points[0];
      const r = Math.max(reach / 4, (task.range ?? 1000) * upm);
      for (const e of enemyOf(task.team)) {
        const at = realAt(e, from);
        if (at && dist2(at, p) <= r) targets.push({ key: e.key, name: e.pilot || e.key, died: e.death !== null ? e.death - off : null, by: e.killedBy ? label(e.killedBy) : null, misplaced: null });
      }
      if (!targets.length) {
        // Nobody there when the attack was due: where the nearest enemy was instead.
        let near = Infinity;
        for (const e of enemyOf(task.team)) {
          const at = realAt(e, from);
          if (at) near = Math.min(near, dist2(at, p));
        }
        findings.push({ kind: 'plan', code: 'noEnemyThere', t: from, values: { m: Number.isFinite(near) ? Math.round(near / upm) : -1 } });
      }
    }
    // How close the attackers came to the targets, in the attack's time.
    let closest: number | null = null;
    for (const a of attackers)
      for (const tg of targets) {
        const tu = byKey.get(tg.key)!;
        for (let t = from; t <= to; t += Math.max(1, (to - from) / 200)) {
          const pa = realAt(a, t);
          const pt = realAt(tu, t);
          if (pa && pt) closest = Math.min(closest ?? Infinity, dist2(pa, pt));
        }
      }
    const attackersDead = attackers.length > 0 && attackers.every((a) => a.death !== null && a.death - off < from);
    const fired = attackers.reduce((n, a) => n + a.fired.filter((t) => t - off >= from - 5 && t - off <= to).length, 0);
    for (const tg of targets) {
      if (tg.misplaced !== null && tg.misplaced > reach) findings.push({ kind: 'plan', code: 'targetElsewhere', t: from, values: { who: tg.name, m: Math.round(tg.misplaced / upm) } });
      if (tg.died !== null) findings.push({ kind: 'ok', code: tg.by ? 'targetKilledBy' : 'targetKilled', t: tg.died, values: { who: tg.name, by: tg.by ?? '', s: Math.round(tg.died - from) } });
    }
    const allDead = targets.length > 0 && targets.every((tg) => tg.died !== null);
    if (!attackers.length) findings.push({ kind: 'unclear', code: 'attackersNotInReplay', t: from, values: {} });
    else if (attackersDead) findings.push({ kind: 'plan', code: 'attackersLost', t: from, values: {} });
    else if (targets.length && !allDead) {
      // Attackers and target never in the replay at the same time: the data cannot say whether they met.
      if (closest === null) findings.push({ kind: 'unclear', code: 'noEngageUnseen', t: from, values: {} });
      else if (closest > reach) findings.push({ kind: 'exec', code: 'noEngage', t: from, values: { m: Math.round(closest / upm), reach: Math.round(reach / upm) } });
      else findings.push({ kind: 'unclear', code: fired ? 'engagedSurvived' : 'closeSurvived', t: from, values: { m: Math.round(closest / upm), n: fired } });
    }
    findings.sort((a, b) => (a.t ?? -1) - (b.t ?? -1));
    const bad = findings.find((x) => x.kind === 'plan') ?? findings.find((x) => x.kind === 'exec') ?? findings.find((x) => x.kind === 'unclear');
    engagements.push({ task: task.id, kind: task.kind, label: task.label || task.kind, team: task.team, attackers: attackers.map((a) => label(a.key)), from, to, targets, closest: closest === null ? null : closest / upm, findings, verdict: allDead ? 'ok' : (bad?.kind ?? 'ok') });
  }

  // Objectives: an objective's flag, and the tasks that take or hold a place.
  const objectives: ObjectiveResult[] = [];
  const objReach = 300 * upm;
  const sideUnits = (team: string) => [...matched].filter(([fid]) => plan.figures.find((x) => x.id === fid)?.team === team).map(([, u]) => u);
  const judgeObjective = (id: string, name: string, team: string, at: Vec3, plannedT: number | null, by: ReplayUnit[]) => {
    let reached: number | null = null;
    let who: string | null = null;
    for (const u of by)
      for (let k = 0; k < u.t.length; k++) {
        const t = u.t[k] - off;
        if (t < 0) continue;
        if (Math.hypot(u.x[k] - at.x, u.z[k] - at.z) <= objReach) {
          if (reached === null || t < reached) {
            reached = t;
            who = label(u.key);
          }
          break;
        }
      }
    // At the end: who is there.
    const endT = Math.min(end, replayEnd);
    const near = (u: ReplayUnit) => {
      if (u.death !== null && u.death - off <= endT) return false;
      const p = realAt(u, Math.min(endT, u.t[u.t.length - 1] - off));
      return !!p && dist2(p, at) <= objReach;
    };
    const ours = sideUnits(team).some(near);
    const theirs = enemyOf(team).some(near);
    const endState: ObjectiveResult['end'] = ours ? 'held' : theirs ? 'lost' : 'empty';
    const verdict: Verdict = reached === null ? 'exec' : endState === 'lost' ? 'plan' : plannedT !== null && reached - plannedT > 60 ? 'exec' : 'ok';
    objectives.push({ id, label: name, team, at, planned: plannedT, reached, by: who, end: endState, verdict });
  };
  for (const f of plan.figures) if (f.kind === 'objective-flag') judgeObjective(f.id, f.label, f.team, f.keys[0] ?? Object.values(f.keys)[0], null, sideUnits(f.team));
  for (const task of plan.tasks ?? []) {
    if (!HOLD_KINDS.has(task.kind) || !task.points?.length) continue;
    const by = task.figures.map((id) => matched.get(id)).filter((u): u is ReplayUnit => !!u);
    judgeObjective(task.id, task.label || task.kind, task.team, task.points[0], taskWindow(plan, task, planEnd, arr).from, by.length ? by : sideUnits(task.team));
  }

  // Formations: a group move's routes (the board's), a mission's groups.
  const formations: FormationResult[] = [];
  const groups = new Map<string, { label: string; members: string[] }>();
  for (const a of plan.arrows) {
    if (!a.group || !a.figure) continue;
    const g = groups.get(a.group) ?? { label: a.formation ?? 'group', members: [] };
    if (!g.members.includes(a.figure)) g.members.push(a.figure);
    groups.set(a.group, g);
  }
  for (const g of plan.mission?.groups ?? []) if (g.units.length >= 2 && !groups.has(g.ref)) groups.set(`m:${g.ref}`, { label: g.name, members: g.units.map((u) => u.figure) });
  for (const [id, g] of groups) {
    const ms = g.members.filter((m) => matched.has(m));
    if (ms.length < 2) continue;
    const lead = ms[0];
    const lu = matched.get(lead)!;
    const cls = classOf(plan.figures.find((x) => x.id === lead)?.kind ?? '');
    const tol = Math.max(OFF_ROUTE[cls], REACH[cls] * 2) * upm;
    let ok = 0;
    let all = 0;
    let broken: FormationResult['broken'] = null;
    let runFrom = -1;
    for (let t = 0; t <= planEnd; t += dt) {
      const pl = plannedAt(lead, t);
      const rl = realAt(lu, t);
      if (!pl || !rl || (lu.death !== null && lu.death - off < t)) continue;
      let worst = 0;
      let who = '';
      for (const m of ms.slice(1)) {
        const mu = matched.get(m)!;
        if (mu.death !== null && mu.death - off < t) continue;
        const pm = plannedAt(m, t);
        const rm = realAt(mu, t);
        if (!pm || !rm) continue;
        const e = Math.hypot(rm.x - rl.x - (pm.x - pl.x), rm.z - rl.z - (pm.z - pl.z));
        if (e > worst) {
          worst = e;
          who = m;
        }
      }
      all++;
      if (worst <= tol) {
        ok++;
        runFrom = -1;
      } else {
        if (runFrom < 0) runFrom = t;
        if (!broken && t - runFrom >= 15) broken = { t: runFrom, member: plan.figures.find((x) => x.id === who)?.label ?? who, off: worst / upm };
      }
    }
    if (!all) continue;
    const share = ok / all;
    formations.push({ group: id, label: g.label, members: ms.map((m) => plan.figures.find((x) => x.id === m)?.label ?? m), held: share >= 0.7 && !broken, share, broken });
  }
  // A formation broken goes onto its members' findings too.
  for (const fm of formations)
    if (fm.broken) {
      const r = results.find((x) => x.label === fm.broken!.member);
      if (r) {
        r.findings.push({ kind: 'exec', code: 'formation', t: fm.broken.t, values: { group: fm.label, m: Math.round(fm.broken.off) } });
        r.findings.sort((a, b) => (a.t ?? -1) - (b.t ?? -1));
        r.verdict = r.findings.find((x) => x.kind !== 'ok')?.kind ?? 'ok';
      }
    }

  // Expected contact against the real contact.
  const contacts: ContactResult[] = [];
  for (const a of expected) {
    let enemy: ContactResult['enemy'] = null;
    for (const e of enemyOf(a.team))
      for (let k = 0; k < e.t.length; k++) {
        if (Math.hypot(e.x[k] - a.centre.x, e.z[k] - a.centre.z) <= a.radius) {
          const t = e.t[k] - off;
          if (!enemy || t < enemy.t) enemy = { t, who: e.pilot || e.type || e.key };
          break;
        }
      }
    const own = figs.filter((f) => f.team === a.team).map((f) => (planned.get(f.id) ?? []).filter((p): p is Vec3 => !!p));
    const routedThrough = own.some((path) => path.some((p) => dist2(p, a.centre) <= a.radius));
    const losses = results.filter((r) => r.team === a.team && r.death && dist2(r.death.at, a.centre) <= a.radius).length;
    contacts.push({ area: a.id, label: a.expected?.threat ?? a.label, team: a.team, enemy, routedThrough, losses });
  }
  const unexpected = results.filter((r) => r.death && !r.death.inExpected).map((r) => ({ figure: r.figure, label: r.label, t: r.death!.t }));

  // Per step: how its routes went.
  const steps: StepResult[] = plan.steps.map((s, i) => {
    const s0 = stepStart(plan, i);
    const s1 = stepEnd(plan, i);
    const here = results.filter((r) => r.waypoints.some((w) => w.step === i));
    let onTime = 0;
    let late = 0;
    let never = 0;
    for (const r of here)
      for (const w of r.waypoints.filter((x) => x.step === i)) {
        if (w.reached === null) never++;
        else if (w.reached - w.planned > Math.max(20, (w.planned - s0) * 0.1)) late++;
        else onTime++;
      }
    const offRoute = here.filter((r) => r.offRoute.some((o) => o.from >= s0 && o.from <= s1)).length;
    const lost = results.filter((r) => r.death && r.death.t >= s0 && r.death.t <= Math.max(s1, i === plan.steps.length - 1 ? Infinity : s1)).length;
    // As for a unit: the first thing in the step that went otherwise than planned.
    const first = here
      .flatMap((r) => r.findings)
      .filter((x) => x.kind !== 'ok' && x.t !== null && x.t >= s0 && (x.t <= s1 || i === plan.steps.length - 1))
      .sort((a, b) => a.t! - b.t!)[0];
    const verdict: Verdict = first?.kind ?? 'ok';
    return { step: i, name: s.name, units: here.length, onTime, late, never, offRoute, lost, verdict };
  });

  const matchedKeys = new Set([...matched.values()].map((u) => u.key));
  return { units: results, engagements, objectives, formations, contacts, unexpected, steps, end, unmatched: units.filter((u) => !matchedKeys.has(u.key)).length };
}

function stepEnd(plan: Plan, i: number): number {
  return i + 1 < plan.steps.length ? stepStart(plan, i + 1) : playbackAt(plan, Infinity).total;
}

/** When a task is due, plan seconds: its own start, else when its unit reaches the waypoint it is bound to; until its time runs out or the plan ends. */
function taskWindow(plan: Plan, task: PlanTask, planEnd: number, arr: ReturnType<typeof arrivals>): { from: number; to: number } {
  let from = task.start ?? 0;
  if (task.start === undefined && task.on) {
    const a = arr.find((x) => x.figure === task.figures[0] && x.step === task.on!.step && x.point === task.on!.from);
    from = a ? a.atPlan : stepStart(plan, task.on.step);
  }
  const to = task.duration ? from + task.duration : Math.max(from + 600, planEnd);
  return { from, to };
}

/** The replay's seconds the plan's 0:00 falls on by default: the match's start. */
export function defaultOffset(d: Dataset, session: number): number {
  const s = replaySessions(d).find((x) => x.index === session);
  return s ? s.start : d.timeRange[0];
}

/**
 * The replay's side word for each plan team ('' when nothing says it). Games hand out sides anew each match, so a team
 * planned as blue may have played as red: the units known to be the same (`same`: a figure and its unit) decide, two
 * sides out of two settle each other, and only without them the names of the teams do.
 */
export function playedAs(plan: Plan, units: readonly ReplayUnit[], same: readonly (readonly [PlanFigure, ReplayUnit | null | undefined])[]): Map<string, string> {
  const sides = [...new Set(units.map((u) => sideWord(u.team)).filter(Boolean))];
  const votes = new Map<string, Map<string, number>>();
  for (const [f, u] of same) {
    const mine = teamSideWord(plan, f.team);
    if (!mine || !u?.team) continue;
    const v = votes.get(mine) ?? votes.set(mine, new Map()).get(mine)!;
    v.set(sideWord(u.team), (v.get(sideWord(u.team)) ?? 0) + 1);
  }
  const planned = [...new Set(same.map(([f]) => teamSideWord(plan, f.team)).filter(Boolean))];
  const as = new Map<string, string>();
  for (const [mine, v] of votes) as.set(mine, [...v].sort((a, b) => b[1] - a[1] || Number(b[0] === mine) - Number(a[0] === mine))[0][0]);
  // One of two sides known: the other plan team is the other side.
  if (as.size === 1 && planned.length === 2 && sides.length === 2) {
    const [[mine, played]] = as;
    as.set(planned.find((p) => p !== mine)!, sides.find((s) => s !== played)!);
  }
  return new Map(plan.teams.map((t) => {
    const mine = teamSideWord(plan, t.id);
    return [t.id, as.get(mine) ?? (sides.includes(mine) ? mine : '')];
  }));
}

/** The side word ("blue", "red", ...) of a team, a squad's its team's: by its name, else its id. */
function teamSideWord(plan: Plan, team: string): string {
  const t = plan.teams.find((x) => x.id === sideOf(plan, team)) ?? plan.teams.find((x) => x.id === team);
  if (!t) return '';
  return sideWord(t.name) === t.name.toLowerCase() ? sideWord(t.id) : sideWord(t.name);
}
