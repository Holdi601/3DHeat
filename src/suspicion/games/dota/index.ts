/**
 * Dota 2 for the detector: the converter's table (`dota-replay`: every hero
 * 7.5 times a second with its player's cursor, every order with its point,
 * pings) and its `units` sidecar (towers, creeps, wards, couriers once a
 * second).
 *
 * What a team can see is the fog of war: the game shows only what lies within
 * sight of the team's own units. The replay does not say what each team saw,
 * so it is worked out here generously - every allied unit's day sight, no
 * trees, no high ground - so that anything the team might have seen counts as
 * seen. A player acting on an enemy hero outside that is acting on something
 * the game did not show them:
 *
 * - `dota.cursor`: the cursor following an enemy hero in the fog (map hack: the hidden hero shown on the map or
 *   the screen, and the mouse drawn to it).
 * - `dota.order`: an attack or a spell aimed at a point right where a hidden enemy hero stood (a pre-aimed spell
 *   into the fog that lands on someone unseen).
 *
 * Both are judged against everyone's: a good player reads the map and guesses right sometimes, a map hack guesses
 * right all the time. Teammates' pings at a spot count as being told.
 */

import type { GameModule, GameRules, MatchInput, Observation, SignalModule, SusPlayer, ViewTrack } from '../../types';
import { matchFiles, readColumns, type Columns } from '../common/columns';
import type { GameEnv } from '../common/env';
import { groupMatches } from '../common/group';

const DOTA_RULES: GameRules = {
  fovDeg: 360,
  vfovDeg: 180,
  lagSec: 0.3,
  memorySec: 3,
  calloutSec: 1,
  reactionFloorSec: 0.2,
  head: { up: 100, radius: 40 },
  body: { up: 60, radius: 60 },
  trackIsEye: false,
};

/** Sight radius (game units) by unit class, the larger of day and night. */
function sightOf(cls: string): number {
  if (/Tower|Watch_Tower/.test(cls)) return 1900;
  if (/Observer_Ward/.test(cls)) return 1600;
  if (/Fort|Barracks|Fountain/.test(cls)) return 1200;
  if (/Creep/.test(cls)) return 800;
  if (/Courier/.test(cls)) return 500;
  if (/Hero/.test(cls)) return 1800;
  if (/Announcer|Shop|Filler|Blocker|XP_Fountain|Twin_Gate|LotusPool|HallofFame|NeutralItemStash|Poogie/.test(cls)) return 0;
  return 800;
}

const HERO_SIGHT = 1800;
/** The fog grid step (s). */
const STEP = 0.5;

interface Hero {
  player: number;
  team: number;
  t: Float64Array;
  x: Float32Array;
  y: Float32Array;
  z: Float32Array;
  cx: Float32Array;
  cy: Float32Array;
}

export interface DotaMatch {
  input: MatchInput;
  heroes: Hero[];
  /** Per step and enemy hero (player index): 1 when the other team may have seen them. */
  seen: Map<number, Uint8Array>;
  t0: number;
  steps: number;
  orders: { t: number; player: number; x: number; y: number; kind: string }[];
  pings: { t: number; team: number; x: number; y: number }[];
}

export const DOTA_MATCH = new WeakMap<MatchInput, DotaMatch>();

function heroAt(h: Hero, t: number): number {
  const a = h.t;
  if (!a.length || t < a[0] - 0.5 || t > a[a.length - 1] + 0.5) return -1;
  let lo = 0, hi = a.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (a[mid] <= t) lo = mid;
    else hi = mid - 1;
  }
  return Math.abs(a[lo] - t) <= 0.5 ? lo : -1;
}

/** Builds the match: heroes, the generous fog model, orders and pings. */
export function dotaMatchOf(c: Columns, units: Columns | null, name: string): DotaMatch {
  const n = c.n;
  const T = c.num.get('time')!, X = c.num.get('x')!, Y = c.num.get('y')!, Z = c.num.get('z') ?? new Float64Array(n);
  const CX = c.num.get('cursorX') ?? new Float64Array(n).fill(NaN), CY = c.num.get('cursorY') ?? new Float64Array(n).fill(NaN);
  const slot = c.num.get('slot')!;
  const ev = c.text.get('event')!, team = c.text.get('team')!, hero = c.text.get('hero')!, other = c.text.get('other');
  const L = (t: { codes: Int32Array; labels: string[] }, i: number) => t.labels[t.codes[i]];
  const players: SusPlayer[] = [];
  const bySlot = new Map<number, number>();
  const teams = new Map<string, number>();
  const POS = ev.labels.indexOf('position');
  for (let i = 0; i < n; i++) {
    if (ev.codes[i] !== POS || !(slot[i] >= 0)) continue;
    if (bySlot.has(slot[i])) continue;
    const tm = L(team, i);
    if (!teams.has(tm)) teams.set(tm, teams.size);
    bySlot.set(slot[i], players.length);
    players.push({ key: `dota:${name}:${slot[i]}`, name: L(hero, i), team: teams.get(tm)!, side: tm });
  }
  const rows = players.map(() => [] as number[]);
  for (let i = 0; i < n; i++) if (ev.codes[i] === POS && bySlot.has(slot[i])) rows[bySlot.get(slot[i])!].push(i);
  const heroes: Hero[] = rows.map((r, p) => {
    r.sort((a, b) => T[a] - T[b]);
    const f = (a: Float64Array) => Float32Array.from(r, (i) => a[i]);
    return { player: p, team: players[p].team, t: Float64Array.from(r, (i) => T[i]), x: f(X), y: f(Y), z: f(Z), cx: f(CX), cy: f(CY) };
  });
  const tracks: ViewTrack[] = heroes
    .filter((h) => h.t.length > 1)
    .map((h) => ({ player: h.player, rate: 7.5, t: h.t, pos: Float32Array.from({ length: h.t.length * 3 }, (_, k) => (k % 3 === 0 ? h.x[(k / 3) | 0] : k % 3 === 1 ? h.y[(k / 3) | 0] : h.z[(k / 3) | 0])), yaw: new Float32Array(h.t.length), pitch: new Float32Array(h.t.length) }));
  let t0 = Infinity, t1 = -Infinity;
  for (const h of heroes) if (h.t.length) (t0 = Math.min(t0, h.t[0])), (t1 = Math.max(t1, h.t[h.t.length - 1]));
  const steps = Math.max(0, Math.ceil((t1 - t0) / STEP) + 1);
  // Allied sight sources per step and team: heroes' samples and the units' (each unit's last place within 1.5 s).
  const sources: { team: number; x: number; y: number; r: number }[][] = Array.from({ length: steps }, () => []);
  for (const h of heroes)
    for (let s = 0; s < steps; s++) {
      const j = heroAt(h, t0 + s * STEP);
      if (j >= 0) sources[s].push({ team: h.team, x: h.x[j], y: h.y[j], r: HERO_SIGHT });
    }
  if (units) {
    const uT = units.num.get('time'), uX = units.num.get('x'), uY = units.num.get('y'), uTeam = units.text.get('team'), uCls = units.text.get('class');
    if (uT && uX && uY && uTeam && uCls)
      for (let i = 0; i < units.n; i++) {
        const tm = teams.get(L(uTeam, i));
        const r = sightOf(L(uCls, i));
        if (tm === undefined || !r) continue;
        const s0 = Math.max(0, Math.floor((uT[i] - t0) / STEP));
        for (let s = s0; s < Math.min(steps, s0 + Math.ceil(1.5 / STEP)); s++) sources[s].push({ team: tm, x: uX[i], y: uY[i], r });
      }
  }
  const seen = new Map<number, Uint8Array>();
  for (const h of heroes) {
    const a = new Uint8Array(steps);
    for (let s = 0; s < steps; s++) {
      const j = heroAt(h, t0 + s * STEP);
      if (j < 0) {
        a[s] = 1;
        continue;
      }
      for (const q of sources[s])
        if (q.team !== h.team && (q.x - h.x[j]) ** 2 + (q.y - h.y[j]) ** 2 <= q.r * q.r) {
          a[s] = 1;
          break;
        }
    }
    seen.set(h.player, a);
  }
  const orders: DotaMatch['orders'] = [];
  const pings: DotaMatch['pings'] = [];
  const ORDER = ev.labels.indexOf('order');
  const PING = ev.labels.indexOf('ping');
  for (let i = 0; i < n; i++) {
    const e = ev.codes[i];
    if (e === ORDER && bySlot.has(slot[i])) orders.push({ t: T[i], player: bySlot.get(slot[i])!, x: X[i], y: Y[i], kind: other ? L(other, i) : '' });
    else if (e === PING) pings.push({ t: T[i], team: teams.get(L(team, i)) ?? -1, x: X[i], y: Y[i] });
  }
  const input: MatchInput = { game: 'dota', match: name, map: 'dota', source: name, players, tracks, weapons: [], shots: [], hits: [], sounds: [], reveals: [], sight: null, rules: DOTA_RULES };
  const dm: DotaMatch = { input, heroes, seen, t0, steps, orders, pings };
  DOTA_MATCH.set(input, dm);
  return dm;
}

/** Hidden from `team` at t: not seen in the last `hold` seconds (the fog closes behind a hero a moment later). */
function hiddenFrom(dm: DotaMatch, hero: number, t: number, hold = 3): boolean {
  const a = dm.seen.get(hero);
  if (!a) return false;
  const s1 = Math.floor((t - dm.t0) / STEP);
  for (let s = Math.max(0, s1 - Math.ceil(hold / STEP)); s <= Math.min(dm.steps - 1, s1 + 1); s++) if (a[s]) return false;
  return s1 >= 0 && s1 < dm.steps;
}

/** A teammate pinged near (x, y) in the 10 s before t. */
function pinged(dm: DotaMatch, team: number, x: number, y: number, t: number): boolean {
  return dm.pings.some((p) => p.team === team && p.t <= t && p.t > t - 10 && (p.x - x) ** 2 + (p.y - y) ** 2 < 1500 ** 2);
}

/** Cursor within this of a hidden hero (game units). */
const NEAR = 250;

const cursor: SignalModule = {
  id: 'dota.cursor',
  family: 'info',
  games: ['dota'],
  judge: { kind: 'value', tail: 'high', hardLimit: 6, power: 0.6, cap: 3, minBaseline: 30 },
  observe(m) {
    const dm = DOTA_MATCH.get(m);
    if (!dm) return [];
    const out: Observation[] = [];
    for (const me of dm.heroes) {
      let run: { e: number; t0: number; t1: number; moved: number; lx: number; ly: number } | null = null;
      const close = () => {
        if (run && run.t1 - run.t0 >= 1) out.push({ signal: 'dota.cursor', player: me.player, target: run.e, t0: run.t0, t1: run.t1, value: run.moved >= 200 ? run.t1 - run.t0 : (run.t1 - run.t0) / 4, facts: { seconds: Math.round((run.t1 - run.t0) * 10) / 10, moved: Math.round(run.moved) } });
        run = null;
      };
      let next = -Infinity;
      for (let j = 0; j < me.t.length; j++) {
        const t = me.t[j];
        if (t < next) continue;
        next = t + STEP;
        const cx = me.cx[j], cy = me.cy[j];
        if (!(cx === cx && cy === cy)) continue;
        let on = -1, ex = 0, ey = 0;
        for (const e of dm.heroes) {
          if (e.team === me.team) continue;
          const k = heroAt(e, t);
          if (k < 0 || (e.x[k] - cx) ** 2 + (e.y[k] - cy) ** 2 > NEAR * NEAR) continue;
          if (!hiddenFrom(dm, e.player, t) || pinged(dm, me.team, e.x[k], e.y[k], t)) continue;
          on = e.player;
          ex = e.x[k];
          ey = e.y[k];
          break;
        }
        const r = run as { e: number; t0: number; t1: number; moved: number; lx: number; ly: number } | null;
        if (on < 0 || (r && r.e !== on)) close();
        if (on < 0) continue;
        if (!run) run = { e: on, t0: t, t1: t, moved: 0, lx: ex, ly: ey };
        else {
          run.moved += Math.hypot(ex - run.lx, ey - run.ly);
          run.lx = ex;
          run.ly = ey;
          run.t1 = t;
        }
      }
      close();
    }
    return out;
  },
};

/** Orders aimed at a point (not walking there): spells and attacks on the ground. An order at a unit says nothing: the
 *  game takes one only at what the player's team sees, and a creep may stand beside a hidden hero. */
const AIMED = /cast.*position|attack_move|vector.*position/i;
/** Orders at one hero closer together than this (s) are one moment: many people click many times. */
const SAME = 3;

const order: SignalModule = {
  id: 'dota.order',
  family: 'info',
  games: ['dota'],
  judge: { kind: 'rate', tail: 'high', power: 0.5, cap: 2, minBaseline: 20 },
  observe(m) {
    const dm = DOTA_MATCH.get(m);
    if (!dm) return [];
    const out: Observation[] = [];
    const last = new Map<number, number>();
    for (const o of [...dm.orders].sort((a, b) => a.t - b.t)) {
      if (!AIMED.test(o.kind) || !(o.x === o.x)) continue;
      const me = dm.heroes[o.player];
      let near = -1;
      for (const e of dm.heroes) {
        if (e.team === me.team) continue;
        const k = heroAt(e, o.t);
        if (k >= 0 && (e.x[k] - o.x) ** 2 + (e.y[k] - o.y) ** 2 <= 200 * 200) near = e.player;
      }
      if (near < 0) continue;
      const pair = o.player * dm.heroes.length + near;
      const again = o.t - (last.get(pair) ?? -Infinity) < SAME;
      last.set(pair, o.t);
      if (again) continue;
      // Rate: of the aimed orders on an enemy hero, the share where that hero was hidden and nobody pinged it.
      const k = heroAt(dm.heroes[near], o.t);
      const hidden = hiddenFrom(dm, near, o.t, 2) && !pinged(dm, me.team, dm.heroes[near].x[k], dm.heroes[near].y[k], o.t);
      out.push({ signal: 'dota.order', player: o.player, target: near, t0: o.t - 2, t1: o.t + 1, value: hidden ? 1 : 0, facts: { order: o.kind } });
    }
    return out;
  },
};

export const DOTA_SIGNALS: SignalModule[] = [cursor, order];

export async function loadDota(files: File[]): Promise<MatchInput> {
  const mf = await matchFiles(files);
  if (!mf) throw new Error('no Dota table');
  const c = await readColumns(mf.table, ['time', 'x', 'y', 'z', 'slot', 'cursorX', 'cursorY'], ['event', 'team', 'hero', 'other']);
  if (!c.num.has('cursorX') || !c.text.has('hero')) throw new Error('not a Dota table');
  const uf = mf.sidecars.get('units');
  const u = uf ? await readColumns(uf, ['time', 'x', 'y'], ['team', 'class']) : null;
  return dotaMatchOf(c, u, mf.name).input;
}

export function dotaModule(_env?: GameEnv): GameModule {
  return { game: 'dota', matches: (files) => groupMatches(files, 'dota', (h) => !!h && /dota/i.test(String(h.kind ?? h.game ?? ''))), load: loadDota, signals: DOTA_SIGNALS };
}
