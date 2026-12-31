/**
 * World of Warships and World of Tanks for the detector: the converters' `salvo` rows, one per volley (ships: every
 * ship in sight of the recording player; tanks: the recording player's own shots), say where the shells were aimed,
 * where the target would have been had it kept its course (`leadSide`, the aim against that place) and where it
 * really was (`aimSide`), across the line of fire. A shell flies for seconds, so the gunner has to judge both.
 *
 * - `volley.lead`: the share of volleys at a crossing target laid within a tenth of its length on the exact lead.
 *   Hands and the sight's scale get there now and then, a program that works the lead out does so nearly every time.
 * - `volley.turn`: the target turned while the shells flew, and the volley was laid on where it really came to be,
 *   not on where it was heading. Guessing a turn is part of the game; being right every time is not.
 *
 * Both are shares against everyone else's. The server spreads the shells and works out the hits, so nothing here says
 * anything about luck. The bots of co-op battles (`:Name:`) are left out.
 */

import type { GameModule, GameRules, MatchInput, Observation, SignalModule, SusPlayer, ViewTrack } from '../types';
import { matchFiles, numAt, readColumns, textAt, type Columns } from './common/columns';
import type { GameEnv } from './common/env';
import { groupMatches } from './common/group';

export interface Volley {
  t: number;
  player: number;
  target: number;
  shells: number;
  /** Aim against the exact lead, aim against where the target was, the target's own move: target lengths, across the line of fire. */
  lead: number;
  real: number;
  turn: number;
  /** How far ahead the aim had to be, target lengths. */
  ahead: number;
  /** Flight time (s) and distance (m). */
  seconds: number;
  metres: number;
}

/** "On the lead", in target lengths across the line of fire. */
const ON = 0.1;
/** Volleys at a target that crossed at least this far while the shells flew (target lengths). */
const CROSSES = 0.6;
/** The target's own move from which its turn counts, and how close the aim had to be to where it really was. */
const TURNED = 0.4;
const ON_TURN = 0.15;

const BOT = /^:.*:$/;
const NUM = ['time', 'x', 'y', 'z', 'round', 'shells', 'leadSide', 'aimSide', 'turnSide', 'targetLength', 'targetSideSpeed', 'seconds', 'aimDistance', 'unitMetres', 'toX', 'toZ'];
const TEXT = ['event', 'player', 'team', 'other', 'weapon', 'targetHow', 'map'];

const RULES: GameRules = {
  fovDeg: 120,
  vfovDeg: 60,
  lagSec: 0.5,
  memorySec: 10,
  calloutSec: 1.5,
  reactionFloorSec: 0.3,
  head: { up: 0, radius: 10 },
  body: { up: 0, radius: 10 },
  trackIsEye: true,
};

const VOLLEYS = new WeakMap<MatchInput, Volley[]>();

/** The match of a table with `salvo` rows; without them (an older converter) a match with nothing to measure. */
export function volleyMatchOf(c: Columns, name: string, game: string): MatchInput {
  const players: SusPlayer[] = [];
  const index = new Map<string, number>();
  const teams = new Map<string, number>();
  const rows: number[][] = [];
  const events = c.text.get('event');
  let unit = 1;
  const salvos: number[] = [];
  for (let i = 0; i < c.n; i++) {
    const ev = events ? events.labels[events.codes[i]] : '';
    if (ev === 'salvo') {
      salvos.push(i);
      const u = numAt(c, 'unitMetres', i);
      if (u > 0) unit = u;
    }
    if (ev !== 'position') continue;
    const who = textAt(c, 'player', i);
    if (!who || BOT.test(who)) continue;
    let p = index.get(who);
    if (p === undefined) {
      const side = textAt(c, 'team', i);
      if (!teams.has(side)) teams.set(side, teams.size);
      p = players.length;
      index.set(who, p);
      players.push({ key: `${game}:${who}`, name: who, team: teams.get(side)!, side });
      rows.push([]);
    }
    rows[p].push(i);
  }
  const tracks: ViewTrack[] = [];
  const aimed: number[][] = rows.map(() => []);
  for (const i of salvos) {
    const p = index.get(textAt(c, 'player', i));
    if (p !== undefined && Number.isFinite(numAt(c, 'toX', i))) aimed[p].push(i);
  }
  rows.forEach((r, p) => {
    const at = r.filter((i, k) => Number.isFinite(numAt(c, 'x', i)) && (k === 0 || numAt(c, 'time', i) > numAt(c, 'time', r[k - 1])));
    const n = at.length;
    if (n < 2) return;
    const span = numAt(c, 'time', at[n - 1]) - numAt(c, 'time', at[0]);
    const tr: ViewTrack = { player: p, rate: span > 0 ? (n - 1) / span : 1, t: new Float64Array(n), pos: new Float32Array(n * 3), yaw: new Float32Array(n), pitch: new Float32Array(n) };
    at.forEach((i, k) => {
      tr.t[k] = numAt(c, 'time', i);
      tr.pos[k * 3] = numAt(c, 'x', i) * unit;
      tr.pos[k * 3 + 1] = numAt(c, 'z', i) * unit;
      tr.pos[k * 3 + 2] = (numAt(c, 'y', i) || 0) * unit;
    });
    // The replay holds no view of the others: they look where their latest volley went.
    const own = (aimed[p] ?? []).sort((a, b) => numAt(c, 'time', a) - numAt(c, 'time', b));
    for (let k = 0, v = -1; k < n; k++) {
      while (v + 1 < own.length && numAt(c, 'time', own[v + 1]) <= tr.t[k]) v++;
      const s = own[Math.max(0, v)];
      if (s !== undefined) tr.yaw[k] = (Math.atan2(numAt(c, 'toZ', s) - numAt(c, 'z', s), numAt(c, 'toX', s) - numAt(c, 'x', s)) * 180) / Math.PI;
    }
    tracks.push(tr);
  });
  const volleys: Volley[] = [];
  for (const i of salvos) {
    const player = index.get(textAt(c, 'player', i));
    const target = index.get(textAt(c, 'other', i));
    const length = numAt(c, 'targetLength', i);
    const lead = numAt(c, 'leadSide', i) / length;
    // A target picked among two close to the aim may be the wrong one: not measured.
    if (player === undefined || !(length > 0) || !Number.isFinite(lead) || !/^(nearest|recorded|named)$/.test(textAt(c, 'targetHow', i) || 'nearest')) continue;
    if (!/^(|main.*|gun)$/.test(textAt(c, 'weapon', i))) continue;
    const seconds = numAt(c, 'seconds', i);
    volleys.push({
      t: numAt(c, 'time', i), player, target: target ?? -1, shells: numAt(c, 'shells', i) || 1, lead, real: numAt(c, 'aimSide', i) / length, turn: numAt(c, 'turnSide', i) / length,
      ahead: (numAt(c, 'targetSideSpeed', i) * seconds) / length, seconds, metres: numAt(c, 'aimDistance', i),
    });
  }
  const input: MatchInput = {
    game, match: name, map: textAt(c, 'map', 0).replace(/^.*\//, ''), source: name, players, tracks, weapons: [], shots: [], hits: [], sounds: [], reveals: [], sight: null, rules: RULES, unitScale: 1 / unit, yUp: true,
  };
  VOLLEYS.set(input, volleys);
  return input;
}

const GAMES = ['wows', 'wot'];
const pctOf = (lengths: number) => Math.round(Math.abs(lengths) * 100);
const facts = (v: Volley) => ({ km: Math.round(v.metres / 100) / 10, flight: Math.round(v.seconds * 10) / 10, ahead: Math.round(v.ahead * 10) / 10 });

const leadOn: SignalModule = {
  id: 'volley.lead',
  family: 'aim',
  games: GAMES,
  judge: { kind: 'rate', tail: 'high', power: 0.4, cap: 2.5, minBaseline: 300 },
  observe(m) {
    const out: Observation[] = [];
    for (const v of VOLLEYS.get(m) ?? []) {
      // A single shell says where the spread sent it, not where it was aimed.
      if (!(v.ahead >= CROSSES) || Math.abs(v.turn) >= TURNED || (m.game === 'wows' && v.shells < 2)) continue;
      out.push({ signal: 'volley.lead', player: v.player, ...(v.target >= 0 ? { target: v.target } : {}), t0: v.t - 1, t1: v.t + v.seconds, value: Math.abs(v.lead) <= ON ? 1 : 0, facts: { ...facts(v), off: pctOf(v.lead) } });
    }
    return out;
  },
};

const turnOn: SignalModule = {
  id: 'volley.turn',
  family: 'info',
  games: GAMES,
  judge: { kind: 'rate', tail: 'high', power: 0.4, cap: 2.5, minBaseline: 150 },
  observe(m) {
    const out: Observation[] = [];
    for (const v of VOLLEYS.get(m) ?? []) {
      if (!(Math.abs(v.turn) >= TURNED) || (m.game === 'wows' && v.shells < 2)) continue;
      out.push({ signal: 'volley.turn', player: v.player, ...(v.target >= 0 ? { target: v.target } : {}), t0: v.t - 1, t1: v.t + v.seconds, value: Math.abs(v.real) <= ON_TURN ? 1 : 0, facts: { ...facts(v), off: pctOf(v.real), moved: pctOf(v.turn) } });
    }
    return out;
  },
};

export const VOLLEY_SIGNALS: SignalModule[] = [leadOn, turnOn];

async function load(files: File[], game: string): Promise<MatchInput> {
  const mf = await matchFiles(files);
  if (!mf) throw new Error('no table');
  return volleyMatchOf(await readColumns(mf.table, NUM, TEXT), mf.name, game);
}

const moduleOf = (game: string, signals: SignalModule[]): GameModule => ({ game, matches: (files) => groupMatches(files, game), load: (files) => load(files, game), signals });

export const shipsModule = (_env?: GameEnv): GameModule => moduleOf('wows', VOLLEY_SIGNALS);
export const tanksModule = (_env?: GameEnv): GameModule => moduleOf('wot', VOLLEY_SIGNALS);
