/**
 * DCS World and IL-2 for the detector: Tacview recordings as the viewer's
 * converter writes them (`acmi-to-parquet`, `.3dheat`: every object a track
 * of its own - aircraft, missiles, bombs - with its kind, name, pilot and
 * side, and the launch, hit and kill events worked out from them).
 *
 * The signals are about what the sim's own numbers allow, with the weapons'
 * data from the user's install (the ranges catalogue, `ranges.json`):
 *
 * - `acmi.missileSpeed`: a missile faster than its top Mach.
 * - `acmi.missileRange`: a missile that flew far farther than its greatest launch range.
 *
 * Not a check: a missile's life time. The sims keep a missile flying after it (a lofted one in the recordings falls
 * for minutes at speed), so a long flight says nothing.
 * - `acmi.missileG`: a missile turning harder than its G limit, over a whole second.
 * - `acmi.g`: an aircraft pulling more than any airframe or pilot can, for two seconds.
 * - `acmi.speed`: an aircraft faster or climbing faster than any can.
 * - `acmi.jump`: a unit placed far from where it was, faster than anything flies (a teleport).
 * - `acmi.unseen` (information): a missile at an aircraft that nothing of the shooter's side could see - too far for
 *   eyes, outside their own radar, out of every friendly radar's range (AWACS, datalinked fighters, ground radars).
 *
 * A server's recording comes from the server's own state, and the sims work
 * missiles out there, so a moment that breaks these is as likely a gap in the
 * recording or a bug as help: each says "cheat or game bug". Who looked where
 * is not in these recordings (only the aircraft's attitude) and line of sight
 * over a theatre's terrain is not read, so the generic information signals
 * have nothing to work on here; datalinks and AWACS would make them unfair
 * anyway.
 */

import type { GameModule, GameRules, MatchInput, Observation, SignalModule, SusPlayer, ViewTrack } from '../../types';
import { matchFiles, readColumns, type Columns } from '../common/columns';
import type { GameEnv } from '../common/env';
import { groupMatches } from '../common/group';

export const ACMI_RULES: GameRules = {
  fovDeg: 140,
  vfovDeg: 100,
  lagSec: 0.5,
  memorySec: 30,
  calloutSec: 2,
  reactionFloorSec: 0.25,
  head: { up: 0, radius: 6 },
  body: { up: 0, radius: 8 },
  trackIsEye: true,
};

interface Obj {
  id: string;
  type: string;
  name: string;
  pilot: string;
  side: string;
  human: boolean;
  launcher: string;
  t: Float64Array;
  x: Float32Array;
  y: Float32Array;
  z: Float32Array;
  heading: Float32Array;
  pitch: Float32Array;
  /** Where it ended, when the recording says so with a second row of the same moment (a missile's place of impact). */
  end: [number, number, number] | null;
}

interface MissileSpec {
  name: string;
  cls: string;
  machMax?: number;
  lifeTime?: number;
  rangeMax?: number;
  gLimit?: number;
}

export interface AcmiMatch {
  input: MatchInput;
  objects: Obj[];
  byId: Map<string, Obj>;
  playerOf: Map<string, number>;
  missiles: Map<string, MissileSpec>;
  /** Unit name (normalised) -> what it can sense, from the catalogue; empty without one. */
  radars: Map<string, UnitSense>;
  /** The game's era: IL-2's aircraft fly far slower than DCS's. */
  game: 'dcs' | 'il2';
}

export const ACMI_MATCH = new WeakMap<MatchInput, AcmiMatch>();

const NUM = ['Time', 'X', 'Y', 'Altitude', 'Heading', 'Pitch'];
const TEXT = ['Object', 'Type', 'Name', 'Pilot', 'Coalition', 'Actor', 'Launcher', 'Event', 'Recording'];

/** Seconds without a sample that end an object's track. */
const GAP = 5;
/** A weapon faster than this from one row to the next (m/s, over more than JUMP_M) is another one under the same id. */
const WEAPON_JUMP = 4000;
const JUMP_M = 500;

const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

/** The catalogue's missiles by every label, normalised. */
export function missileSpecs(raw: unknown): Map<string, MissileSpec> {
  const out = new Map<string, MissileSpec>();
  const r = raw as { weapons?: { cls: string; name: string; labels?: string[]; detail?: Record<string, unknown> }[] } | null;
  for (const w of r?.weapons ?? []) {
    if (!/^(aam|sam|atgm|strike)$/.test(w.cls)) continue;
    const d = w.detail ?? {};
    const n = (k: string) => (typeof d[k] === 'number' ? (d[k] as number) : undefined);
    const spec: MissileSpec = { name: w.name, cls: w.cls, machMax: n('machMax'), lifeTime: n('lifeTime'), rangeMax: n('rangeMax'), gLimit: n('gLimit') };
    for (const l of [w.name, ...(w.labels ?? [])]) if (l && !out.has(norm(l))) out.set(norm(l), spec);
  }
  return out;
}

/** A radar whose range the catalogue does not give is taken to see this far (m) - generous. */
const RADAR_UNKNOWN = 160_000;
/** Early-warning aircraft see this far (m). */
const AWACS_RANGE = 400_000;
const AWACS = /^(E2|E3|A50|KJ2000|E2D|E3A|A50U)/;

/** What a unit can sense: its longest radar (m, 0 = none) and whether it has a radar warner. */
export interface UnitSense {
  radar: number;
  rwr: boolean;
}

/** Each unit's sensors by every name it goes by, normalised: aircraft, ships, ground radars, AWACS. */
export function unitRadars(raw: unknown): Map<string, UnitSense> {
  const out = new Map<string, UnitSense>();
  const r = raw as { sensors?: Record<string, { kind?: string; range?: number | null }> | { id: string; kind?: string; range?: number | null }[]; units?: { names: string[]; sensors?: string[] }[] } | null;
  const sensors = new Map<string, { kind: string; range: number }>();
  const list = Array.isArray(r?.sensors) ? r!.sensors : Object.entries(r?.sensors ?? {}).map(([id, v]) => ({ ...v, id }));
  for (const x of list as { id: string; kind?: string; range?: number | null }[]) sensors.set(x.id, { kind: x.kind ?? '', range: x.range && x.range > 0 ? x.range : RADAR_UNKNOWN });
  for (const u of r?.units ?? []) {
    const own = (u.sensors ?? []).map((id) => sensors.get(id)).filter((x): x is { kind: string; range: number } => !!x);
    const radar = Math.max(0, ...own.filter((x) => x.kind === 'radar').map((x) => x.range));
    const rwr = own.some((x) => x.kind === 'rwr');
    for (const n of u.names) {
      const k = norm(n);
      const have = out.get(k);
      out.set(k, { radar: Math.max(have?.radar ?? 0, AWACS.test(k) ? AWACS_RANGE : radar), rwr: rwr || !!have?.rwr });
    }
  }
  return out;
}

/** A missile's data by its recorded name: the exact label, else the longest label it starts with. */
export function specOf(specs: Map<string, MissileSpec>, name: string): MissileSpec | null {
  const k = norm(name);
  if (!k) return null;
  const exact = specs.get(k);
  if (exact) return exact;
  let best: MissileSpec | null = null;
  let len = 3;
  for (const [l, s] of specs)
    if (l.length > len && k.startsWith(l)) {
      best = s;
      len = l.length;
    }
  return best;
}

/** Builds the match from its columns. */
export function acmiMatchOf(c: Columns, name: string, specs: Map<string, MissileSpec>, game: 'dcs' | 'il2'): AcmiMatch {
  const n = c.n;
  const T = c.num.get('Time')!, X = c.num.get('X')!, Y = c.num.get('Y')!, A = c.num.get('Altitude')!;
  const H = c.num.get('Heading') ?? new Float64Array(n).fill(NaN), P = c.num.get('Pitch') ?? new Float64Array(n).fill(NaN);
  const txt = (k: string) => c.text.get(k) ?? { codes: new Int32Array(n), labels: [''] };
  const obj = txt('Object'), type = txt('Type'), nm = txt('Name'), pilot = txt('Pilot'), side = txt('Coalition'), actor = txt('Actor'), launcher = txt('Launcher');
  const rowsOf = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    if (!(X[i] === X[i] && Y[i] === Y[i] && T[i] === T[i])) continue;
    const k = obj.codes[i];
    let a = rowsOf.get(k);
    if (!a) rowsOf.set(k, (a = []));
    a.push(i);
  }
  const L = (t: { codes: Int32Array; labels: string[] }, i: number) => t.labels[t.codes[i]];
  const objects: Obj[] = [];
  const t0 = Math.min(...[...rowsOf.values()].map((r) => T[r[0]]).filter((v) => v === v));
  // An object's rows, cut where it was not recorded for a while: a recorder reuses ids, and a weapon's id joined to a
  // later one's would fly for minutes.
  const parts: [number, number[], number | null][] = [];
  for (const [k, rows] of rowsOf) {
    rows.sort((a, b) => T[a] - T[b] || a - b);
    const weapon = rows.some((r) => /Missile|Bomb|Rocket|Shell|Projectile/.test(L(type, r)));
    let cur: number[] = [];
    let end: number | null = null;
    const close = () => {
      if (cur.length) parts.push([k, cur, end]);
      cur = [];
      end = null;
    };
    for (const r of rows) {
      const q = cur[cur.length - 1];
      if (q !== undefined) {
        const dt = T[r] - T[q];
        // Two rows of one moment are no movement: the second is where it ended (or the same row again).
        if (dt < 1e-3) {
          end = r;
          continue;
        }
        const d = weapon ? Math.hypot(X[r] - X[q], Y[r] - Y[q], A[r] - A[q]) : 0;
        if (dt > GAP || (d > JUMP_M && d > WEAPON_JUMP * dt)) close();
      }
      cur.push(r);
    }
    close();
  }
  for (const [k, rows, end] of parts) {
    const first = (t: { codes: Int32Array; labels: string[] }) => {
      for (const r of rows) if (t.codes[r]) return L(t, r);
      return '';
    };
    const m = rows.length;
    const o: Obj = {
      id: obj.labels[k],
      type: first(type),
      name: first(nm),
      pilot: first(pilot),
      side: first(side),
      human: false,
      launcher: first(launcher),
      t: new Float64Array(m),
      x: new Float32Array(m),
      y: new Float32Array(m),
      z: new Float32Array(m),
      heading: new Float32Array(m),
      pitch: new Float32Array(m),
      end: end === null ? null : [X[end], Y[end], A[end]],
    };
    const act = first(actor);
    o.human = /^Air/.test(o.type) && !!o.pilot && act !== 'ai' && !/^(AI|\s*)$/i.test(o.pilot);
    rows.forEach((r, j) => {
      o.t[j] = T[r] - t0;
      o.x[j] = X[r];
      o.y[j] = Y[r];
      o.z[j] = A[r];
      o.heading[j] = H[r];
      o.pitch[j] = P[r];
    });
    objects.push(o);
  }
  const byId = new Map(objects.map((o) => [o.id, o]));
  const players: SusPlayer[] = [];
  const playerOf = new Map<string, number>();
  const sides = new Map<string, number>();
  const tracks: ViewTrack[] = [];
  for (const o of objects) {
    if (!o.human) continue;
    let p = playerOf.get(o.pilot);
    if (p === undefined) {
      if (!sides.has(o.side)) sides.set(o.side, sides.size);
      p = players.length;
      players.push({ key: `${game}:${o.pilot}`, name: o.pilot, team: sides.get(o.side)!, side: o.side });
      playerOf.set(o.pilot, p);
    }
  }
  // One view track per player: its aircraft's nose, sorties one after another.
  for (const [pilotName, p] of playerOf) {
    const own = objects.filter((o) => o.human && o.pilot === pilotName).sort((a, b) => a.t[0] - b.t[0]);
    const ts: number[] = [];
    const pos: number[] = [];
    const yaw: number[] = [];
    const pitch: number[] = [];
    for (const o of own)
      for (let j = 0; j < o.t.length; j++) {
        if (ts.length && o.t[j] <= ts[ts.length - 1]) continue;
        ts.push(o.t[j]);
        pos.push(o.x[j], o.y[j], o.z[j]);
        yaw.push(90 - o.heading[j]);
        pitch.push(o.pitch[j] === o.pitch[j] ? o.pitch[j] : 0);
      }
    if (ts.length < 2) continue;
    const span = ts[ts.length - 1] - ts[0];
    tracks.push({ player: p, rate: span > 0 ? (ts.length - 1) / span : 1, t: Float64Array.from(ts), pos: Float32Array.from(pos), yaw: Float32Array.from(yaw), pitch: Float32Array.from(pitch) });
  }
  const input: MatchInput = {
    game,
    match: name,
    map: '',
    source: name,
    players,
    tracks,
    weapons: [],
    shots: [],
    hits: [],
    sounds: [],
    reveals: [],
    sight: null,
    rules: ACMI_RULES,
    clock0: t0,
  };
  const am: AcmiMatch = { input, objects, byId, playerOf, missiles: specs, radars: new Map(), game };
  ACMI_MATCH.set(input, am);
  return am;
}

/** Speed of sound (m/s) at an altitude (m), standard atmosphere. */
export const soundAt = (h: number) => (h < 11000 ? 340.3 - 0.00405 * Math.max(0, h) : 295.1);

/** Per sample window of about `w` seconds: speed (m/s), acceleration (m/s^2, from the velocity change), and the part of it across the way
 *  it flies: the turn, without a motor's push or the drag. */
export function kinematics(o: Pick<Obj, 't' | 'x' | 'y' | 'z'>, w: number): { t: number; v: number; a: number; turn: number; climb: number; dt: number }[] {
  const out: { t: number; v: number; a: number; turn: number; climb: number; dt: number }[] = [];
  let j0 = 0;
  let prev: { t: number; vx: number; vy: number; vz: number } | null = null;
  for (let j = 1; j < o.t.length; j++) {
    while (o.t[j] - o.t[j0] > w * 1.5 && j0 < j - 1) j0++;
    const dt = o.t[j] - o.t[j0];
    if (dt < w * 0.6) continue;
    const vx = (o.x[j] - o.x[j0]) / dt, vy = (o.y[j] - o.y[j0]) / dt, vz = (o.z[j] - o.z[j0]) / dt;
    const t = (o.t[j] + o.t[j0]) / 2;
    const v = Math.hypot(vx, vy, vz);
    let a = NaN;
    let turn = NaN;
    if (prev && t - prev.t >= w * 0.6 && t - prev.t <= w * 2) {
      const [ax, ay, az] = [vx - prev.vx, vy - prev.vy, vz - prev.vz];
      // Along the middle of the two directions: what is left over is across.
      const [mx, my, mz] = [vx + prev.vx, vy + prev.vy, vz + prev.vz];
      const m = Math.hypot(mx, my, mz) || 1;
      const along = (ax * mx + ay * my + az * mz) / m;
      const all = Math.hypot(ax, ay, az);
      a = all / (t - prev.t);
      turn = Math.sqrt(Math.max(0, all * all - along * along)) / (t - prev.t);
    }
    out.push({ t, v, a, turn, climb: vz, dt });
    if (!prev || t - prev.t >= w) prev = { t, vx, vy, vz };
  }
  return out;
}

const G = 9.81;
const cheatOrBug = { cause: 'cheat-or-bug' };

function shooterOf(am: AcmiMatch, o: Obj): number {
  const l = am.byId.get(o.launcher);
  if (!l?.human) return -1;
  return am.playerOf.get(l.pilot) ?? -1;
}

function missileSignal(id: string, judge: SignalModule['judge'], fn: (am: AcmiMatch, o: Obj, spec: MissileSpec, shooter: number) => Observation | null): SignalModule {
  return {
    id,
    family: 'ballistics',
    games: ['dcs', 'il2'],
    judge,
    observe(m) {
      const am = ACMI_MATCH.get(m);
      if (!am) return [];
      const out: Observation[] = [];
      for (const o of am.objects) {
        if (!/Missile/.test(o.type) || o.t.length < 3) continue;
        const shooter = shooterOf(am, o);
        if (shooter < 0) continue;
        const spec = specOf(am.missiles, o.name);
        if (!spec) continue;
        const x = fn(am, o, spec, shooter);
        // A missile's moment is its shooter's.
        if (x) out.push({ ...x, player: shooter });
      }
      return out;
    },
  };
}

const HARD = { kind: 'self' as const, tail: 'high' as const, power: 0.3, cap: 1.5, minBaseline: 1e9 };

const missileSpeed = missileSignal('acmi.missileSpeed', { ...HARD, hardLimit: 2.2 }, (_am, o, s) => {
  if (!s.machMax) return null;
  let best = { r: 0, t: 0, mach: 0 };
  for (const k of kinematics(o, 1)) {
    const j = Math.min(o.t.length - 1, Math.max(0, o.t.findIndex((x) => x >= k.t)));
    const mach = k.v / soundAt(o.z[j]);
    const r = mach / s.machMax;
    if (r > best.r) best = { r, t: k.t, mach };
  }
  // A dive adds speed the top Mach does not count: only well past it says anything. Of 22,157 recorded missiles, one in
  // a hundred reached 1.28 times its top Mach, one in a thousand 1.54, two 2.2 (docs/suspicion-games.md).
  if (!(best.r > 1.6)) return null;
  return { signal: 'acmi.missileSpeed', player: -1, t0: best.t - 1, t1: best.t + 1, value: best.r, p: best.r > 2.2 ? 0.002 : 0.02, facts: { ...cheatOrBug, weapon: s.name, mach: Math.round(best.mach * 100) / 100, limit: s.machMax } };
});

const missileRange = missileSignal('acmi.missileRange', { ...HARD, hardLimit: 4 }, (_am, o, s) => {
  if (!s.rangeMax) return null;
  const last = o.t.length - 1;
  const d = Math.hypot(o.x[last] - o.x[0], o.y[last] - o.y[0], o.z[last] - o.z[0]);
  const r = d / s.rangeMax;
  // The catalogue's greatest range is a launch range, not how far it can coast from high and fast: one in a hundred
  // recorded missiles flew 1.6 times it, one in a thousand 2.6 times, hardly any 4 times.
  if (!(r > 3)) return null;
  return { signal: 'acmi.missileRange', player: -1, t0: o.t[0], t1: o.t[last], value: r, p: r > 4 ? 0.002 : 0.02, facts: { ...cheatOrBug, weapon: s.name, km: Math.round(d / 100) / 10, limit: Math.round(s.rangeMax / 100) / 10 } };
});

const missileG = missileSignal('acmi.missileG', { ...HARD, hardLimit: 1.8 }, (_am, o, s) => {
  // Air-to-air and surface-to-air missiles: an anti-tank missile's spiral and a rocket's are not turns.
  if (!s.gLimit || !/^(aam|sam)$/.test(s.cls)) return null;
  const span = o.t[o.t.length - 1] - o.t[0];
  // Turns need samples: at least four a second.
  if (!(o.t.length / Math.max(1e-6, span) >= 4)) return null;
  let best = { r: 0, t: 0, g: 0 };
  for (const k of kinematics(o, 1)) {
    if (!(k.turn === k.turn)) continue;
    const g = k.turn / G;
    const r = g / s.gLimit;
    if (r > best.r) best = { r, t: k.t, g };
  }
  // One in a thousand recorded missiles turned 1.24 times as hard as its limit, none 1.8 times.
  if (!(best.r > 1.4)) return null;
  return { signal: 'acmi.missileG', player: -1, t0: best.t - 1, t1: best.t + 1, value: best.r, p: best.r > 1.8 ? 0.003 : 0.03, facts: { ...cheatOrBug, weapon: s.name, g: Math.round(best.g), limit: s.gLimit } };
});

/** Aircraft limits: an airframe and its pilot (DCS: jets; IL-2: propeller aircraft and the first jets). */
const AIR_LIMIT = { dcs: { g: 13, speed: 1000, climb: 400 }, il2: { g: 12, speed: 320, climb: 150 } };

/** Times a unit was placed far from where it was (faster than anything flies). */
function jumpsOf(o: Obj, speed: number): number[] {
  const out: number[] = [];
  for (let j = 1; j < o.t.length; j++) {
    const dt = o.t[j] - o.t[j - 1];
    if (!(dt > 0) || dt > 10) continue;
    const d = Math.hypot(o.x[j] - o.x[j - 1], o.y[j] - o.y[j - 1], o.z[j] - o.z[j - 1]);
    if (d > Math.max(500, speed * 1.5 * dt)) out.push(o.t[j]);
  }
  return out;
}

/**
 * Whether an object's rows round a moment are of uneven speed: other pilots' aircraft are put right by the network in
 * small steps, which look like a turn no airframe takes. An aircraft that really turns that hard keeps its speed.
 */
export function uneven(o: Pick<Obj, 't' | 'x' | 'y' | 'z'>, t: number): boolean {
  let j = 1;
  while (j < o.t.length && o.t[j] < t - 6) j++;
  const speeds: number[] = [];
  let lo = Infinity;
  let hi = 0;
  for (; j < o.t.length && o.t[j] <= t + 6; j++) {
    const v = Math.hypot(o.x[j] - o.x[j - 1], o.y[j] - o.y[j - 1], o.z[j] - o.z[j - 1]) / (o.t[j] - o.t[j - 1]);
    speeds.push(v);
    if (Math.abs(o.t[j] - t) <= 3) [lo, hi] = [Math.min(lo, v), Math.max(hi, v)];
  }
  if (!speeds.length) return true;
  const mid = speeds.sort((a, b) => a - b)[speeds.length >> 1];
  return hi > 1.35 * mid || lo < 0.65 * mid;
}

const airG: SignalModule = {
  id: 'acmi.g',
  family: 'movement',
  games: ['dcs', 'il2'],
  judge: { kind: 'self', tail: 'high', hardLimit: 1.2, power: 0.3, cap: 1.5, minBaseline: 1e9 },
  observe(m) {
    const am = ACMI_MATCH.get(m);
    if (!am) return [];
    const lim = AIR_LIMIT[am.game];
    const out: Observation[] = [];
    for (const o of am.objects) {
      if (!o.human || !/FixedWing/.test(o.type)) continue;
      const p = am.playerOf.get(o.pilot)!;
      const ks = kinematics(o, 1);
      const jumps = jumpsOf(o, lim.speed);
      // Two seconds running over the limit (one second's spike is a sample out of place), away from a jump.
      for (let j = 1; j < ks.length; j++) {
        const a = ks[j - 1].turn / G, b = ks[j].turn / G;
        if (!(a > lim.g && b > lim.g) || ks[j].t - ks[j - 1].t > 1.5) continue;
        if (jumps.some((t) => t > ks[j - 1].t - 3 && t < ks[j].t + 3)) continue;
        if (uneven(o, ks[j].t)) continue;
        const g = Math.min(a, b);
        out.push({ signal: 'acmi.g', player: p, t0: ks[j - 1].t - 1, t1: ks[j].t + 1, value: g / lim.g, p: g > lim.g * 1.5 ? 0.003 : 0.03, facts: { ...cheatOrBug, g: Math.round(g), limit: lim.g, aircraft: o.name } });
        j++;
      }
    }
    return out;
  },
};

const airSpeed: SignalModule = {
  id: 'acmi.speed',
  family: 'movement',
  games: ['dcs', 'il2'],
  judge: { kind: 'self', tail: 'high', hardLimit: 1.1, power: 0.3, cap: 1.5, minBaseline: 1e9 },
  observe(m) {
    const am = ACMI_MATCH.get(m);
    if (!am) return [];
    const lim = AIR_LIMIT[am.game];
    const out: Observation[] = [];
    for (const o of am.objects) {
      if (!o.human || !/^Air/.test(o.type)) continue;
      const p = am.playerOf.get(o.pilot)!;
      let worst = { r: 0, t: 0, v: 0, c: 0 };
      const jumps = jumpsOf(o, lim.speed);
      for (const k of kinematics(o, 2)) {
        if (jumps.some((t) => Math.abs(t - k.t) < 4)) continue;
        const r = Math.max(k.v / lim.speed, k.climb / lim.climb);
        if (r > worst.r) worst = { r, t: k.t, v: k.v, c: k.climb };
      }
      if (!(worst.r > 1)) continue;
      out.push({ signal: 'acmi.speed', player: p, t0: worst.t - 2, t1: worst.t + 2, value: worst.r, p: worst.r > 1.3 ? 0.003 : 0.03, facts: { ...cheatOrBug, speed: Math.round(worst.v * 3.6), climb: Math.round(worst.c), aircraft: o.name } });
    }
    return out;
  },
};

const jump: SignalModule = {
  id: 'acmi.jump',
  family: 'movement',
  games: ['dcs', 'il2'],
  judge: { kind: 'self', tail: 'high', hardLimit: 2, power: 0.3, cap: 1.5, minBaseline: 1e9 },
  observe(m) {
    const am = ACMI_MATCH.get(m);
    if (!am) return [];
    const lim = AIR_LIMIT[am.game];
    const out: Observation[] = [];
    for (const o of am.objects) {
      if (!o.human || !/^Air/.test(o.type)) continue;
      const p = am.playerOf.get(o.pilot)!;
      for (let j = 1; j < o.t.length; j++) {
        const dt = o.t[j] - o.t[j - 1];
        if (!(dt > 0) || dt > 10) continue;
        const d = Math.hypot(o.x[j] - o.x[j - 1], o.y[j] - o.y[j - 1], o.z[j] - o.z[j - 1]);
        const r = d / Math.max(500, lim.speed * 1.5 * dt);
        if (!(r > 1)) continue;
        out.push({ signal: 'acmi.jump', player: p, t0: o.t[j - 1] - 2, t1: o.t[j] + 2, value: r, p: 0.01, facts: { ...cheatOrBug, metres: Math.round(d), seconds: Math.round(dt * 100) / 100, aircraft: o.name } });
      }
    }
    return out;
  },
};

/** Sample of an object at time t (the last one at or before, within a few seconds), or -1. */
function objAt(o: Obj, t: number): number {
  if (!o.t.length || t < o.t[0] - 0.5 || t > o.t[o.t.length - 1] + 0.5) return -1;
  let lo = 0;
  let hi = o.t.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (o.t[mid] <= t) lo = mid;
    else hi = mid - 1;
  }
  return Math.abs(o.t[lo] - t) <= 3 ? lo : -1;
}

/** Eyes see an aircraft this far (m), on the generous side (labels and good eyes see further). */
const EYESIGHT = 12000;
/** A fighter's radar looks this far either side of the nose (deg), generous. */
const RADAR_CONE = 70;

/**
 * `acmi.unseen`: a missile fired at an aircraft that nothing the shooter's side had could see when it was fired - too
 * far for eyes, outside the shooter's own radar (range and cone), and out of range of every radar of their side in
 * the air or on the ground (AWACS, other fighters' radars shared by datalink, ground radars). Judged against how
 * often other pilots' missiles are: a server that shows enemies on the map, a call-out by voice or a missile fired
 * blind can explain it - weak alone.
 */
const unseen: SignalModule = {
  id: 'acmi.unseen',
  family: 'info',
  games: ['dcs'],
  judge: { kind: 'rate', tail: 'high', power: 0.3, cap: 1.5, minBaseline: 50 },
  observe(m) {
    const am = ACMI_MATCH.get(m);
    if (!am || !am.radars.size) return [];
    const out: Observation[] = [];
    const air = am.objects.filter((o) => /^Air/.test(o.type));
    // A unit the catalogue does not know is taken to have a radar (generous).
    const senseOf = (o: Obj): UnitSense => am.radars.get(norm(o.name)) ?? (AWACS.test(norm(o.name)) ? { radar: AWACS_RANGE, rwr: true } : { radar: RADAR_UNKNOWN, rwr: true });
    const radarOf = (o: Obj) => senseOf(o).radar;
    const radars = am.objects.filter((o) => !/Missile|Bomb|Shell|Projectile|Decoy|Misc/.test(o.type) && radarOf(o) > 0);
    for (const o of am.objects) {
      if (!/Missile/.test(o.type) || o.t.length < 3) continue;
      const shooter = shooterOf(am, o);
      const l = am.byId.get(o.launcher);
      if (shooter < 0 || !l) continue;
      // Its target: the enemy aircraft it ended nearest (a hit or a near miss).
      const e = o.t.length - 1;
      const [ex, ey, ez] = o.end ?? [o.x[e], o.y[e], o.z[e]];
      let target: Obj | null = null;
      let best = 300;
      for (const a of air) {
        if (a === l || !a.side || a.side === l.side) continue;
        const j = objAt(a, o.t[e]);
        if (j < 0) continue;
        const d = Math.hypot(a.x[j] - ex, a.y[j] - ey, a.z[j] - ez);
        if (d < best) [best, target] = [d, a];
      }
      if (!target) continue;
      const t = o.t[0];
      const li = objAt(l, t);
      const ti = objAt(target, t);
      if (li < 0 || ti < 0) continue;
      const dx = target.x[ti] - l.x[li], dy = target.y[ti] - l.y[li], dz = target.z[ti] - l.z[li];
      const range = Math.hypot(dx, dy, dz);
      // Off the nose: the angle between the launcher's heading / pitch and the line to the target.
      const hd = ((90 - l.heading[li]) * Math.PI) / 180;
      const pt = ((l.pitch[li] === l.pitch[li] ? l.pitch[li] : 0) * Math.PI) / 180;
      const nose = [Math.cos(pt) * Math.cos(hd), Math.cos(pt) * Math.sin(hd), Math.sin(pt)];
      const off = (Math.acos(Math.max(-1, Math.min(1, (nose[0] * dx + nose[1] * dy + nose[2] * dz) / Math.max(1, range)))) * 180) / Math.PI;
      const own = radarOf(l);
      // Its radar warner shows where an enemy radar looks from (a little further than that radar sees).
      const warned = senseOf(l).rwr && radarOf(target) * 1.5 >= range;
      let known = range <= EYESIGHT || (own >= range && off <= RADAR_CONE) || warned;
      let by = '';
      if (!known) {
        for (const r of radars) {
          if (r === l || r.side !== l.side) continue;
          const ri = objAt(r, t);
          if (ri < 0) continue;
          if (Math.hypot(target.x[ti] - r.x[ri], target.y[ti] - r.y[ri], target.z[ti] - r.z[ri]) <= radarOf(r)) {
            known = true;
            by = r.name;
            break;
          }
        }
      }
      void by;
      out.push({
        signal: 'acmi.unseen', player: shooter, t0: t - 5, t1: o.t[e] + 2, value: known ? 0 : 1,
        facts: { weapon: o.name, aircraft: l.name, enemy: target.name, range: Math.round(range / 100) / 10, radar: Math.round(own / 100) / 10, off: Math.round(off) },
      });
    }
    return out;
  },
};

export const ACMI_SIGNALS: SignalModule[] = [missileSpeed, missileRange, missileG, airG, airSpeed, jump, unseen];

/** Reads a recording: the table, and the game's weapon catalogue where the environment has it. */
export async function loadAcmi(files: File[], game: 'dcs' | 'il2', env?: GameEnv): Promise<MatchInput> {
  const mf = await matchFiles(files);
  if (!mf) throw new Error('no recording table');
  const c = await readColumns(mf.table, NUM, TEXT);
  if (!c.num.has('Time') || !c.text.has('Object')) throw new Error('not a Tacview table');
  const raw = env?.ranges ? await env.ranges(game).catch(() => null) : null;
  const am = acmiMatchOf(c, mf.name, missileSpecs(raw), game);
  am.radars = unitRadars(raw);
  am.input.map = String((mf.manifest?.map as string | undefined) ?? '');
  return am.input;
}

export function acmiModule(env?: GameEnv, game: 'dcs' | 'il2' = 'dcs'): GameModule {
  return {
    game,
    matches: (files) => groupMatches(files, game),
    load: (files) => loadAcmi(files, game, env),
    signals: ACMI_SIGNALS,
  };
}
