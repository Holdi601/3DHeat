/**
 * The rows the team debrief needs, taken from a loaded dataset a slice a frame: one match (all its rounds), its
 * positions, views, events and recorded states, as plain arrays a worker takes over. Nothing is worked out here.
 */

import type { SliceJob } from '../data/slices';
import { deathsSteps, inMatch, REVIVE_EVENT } from '../data/deaths';
import { matchOfRow } from '../data/matchRows';
import { gameUnitsPerMetreOf } from '../data/worldUnits';
import { CROUCH_COLUMNS, CUFFED_COLUMNS, DOWN_COLUMNS, PRONE_COLUMNS, SURRENDER_COLUMNS } from '../data/postureColumns';
import { mayHaveRounds, roundPlanSteps } from '../match/roundInfo';
import { rowReader } from '../data/packed';
import { personStateColumns, sideOfWord } from '../person/personStates';
import type { AttributeColumn, Dataset } from '../state/types';
import { HOLD, S_CROUCH, S_CUFFED, S_DOWN, S_PRONE, S_SURRENDERED, type EventKind, type Round } from './types';

/** The columns with the other person of an event, asked row by row: one table may fill `target` for hits and `other` for near misses. */
const OTHER = ['target', 'victim', 'killer', 'attacker', 'other'];
/** Filled where a row's `other` is who a shot nearly hit (`docs/near-misses.md`): nobody it did anything to. */
const MISS = ['misskind'];
const OBJECT = ['object', 'door'];
/** Rows between two looks at the clock, and how long a step may take, ms. */
const LOOK = 1 << 8;
const STEP_MS = 3;

/** An event's name as this debrief's kind; null for one it has no use for. `death` and `hurt` are told by who suffered. */
export function kindOfEvent(name: string): EventKind | 'position' | 'death' | 'hurt' | 'doorState' | 'back' | null {
  const n = name.trim().toLowerCase();
  if (!n || /^(position|pos|sample|move|movement|tick|state)$/.test(n)) return 'position';
  if (/^(shot|shoot|fire|fired|weapon_?fire|gun_?shot|shot_?fired)$/.test(n)) return 'shot';
  if (/^(hit|damage)$/.test(n)) return 'hit';
  if (/^(hurt|player_?hurt|damaged|wounded)$/.test(n)) return 'hurt';
  if (n === 'kill') return 'kill';
  if (/^(death|player_?death|died)$/.test(n)) return 'death';
  if (/^(incapacitate|knock_?down|down_?enemy)$/.test(n)) return 'down';
  if (/^(arrest|arrest_?start|cuff|handcuff|zip_?tie|restrain)$/.test(n)) return 'cuff';
  if (/^door_?open(ed)?$/.test(n)) return 'doorOpen';
  if (/^door_?close(d)?$/.test(n)) return 'doorClose';
  if (/^door_?state$/.test(n)) return 'doorState';
  if (REVIVE_EVENT.test(n)) return 'back';
  return null;
}

/** A door's name in an event: recorders put a number of their own after the level's name. */
export const doorName = (s: string): string => s.trim().replace(/\s+\d+$/, '');

export interface Rows {
  n: number;
  t: Float32Array;
  /** Metres, y up. */
  p: Float32Array;
  yaw: Float32Array;
  pitch: Float32Array;
  person: Uint32Array;
  /** Index into `sides`. */
  side: Uint16Array;
  round: Uint16Array;
  /** Index into `kinds`; 0 a position. */
  kind: Uint8Array;
  /** The other person of an event, -1 none. */
  other: Int32Array;
  /** Index into `doorNames`, -1 none. */
  door: Int32Array;
  /** How far a door's leaf is turned, radians; NaN where the row does not say. Its position is the hinge. */
  turn: Float32Array;
  state: Uint8Array;
  hold: Uint8Array;
  /** 1 where the row says the game steers this person. */
  ai: Uint8Array;
  /** What the numbers stand for. */
  names: string[];
  sides: { name: string; word: 'team' | 'suspect' | 'civilian' | null }[];
  doorNames: string[];
  rounds: Round[];
  /** Per round its session in the data, -1 without sessions. */
  sessionOf: number[];
  /** Who was alive again after a death, and when (`data/deaths.ts`): the round's number, the person, the time. */
  back: [number, number, number][];
  hasStates: boolean;
  hasHold: boolean;
  /** World units a metre, to draw by. */
  upm: number;
}
export const KINDS = ['position', 'shot', 'hit', 'kill', 'down', 'doorOpen', 'doorClose', 'surrender', 'death', 'hurt', 'doorState', 'cuff', 'back'] as const;
/** A door's leaf turned further than this stands open, degrees (either way). */
const AJAR = 1;

const category = (d: Dataset, names: readonly string[]): AttributeColumn | null => {
  for (const n of names) {
    const a = d.attrs.find((x) => x.name.trim().toLowerCase() === n && x.kind === 'category' && !!x.categories);
    if (a) return a;
  }
  return null;
};
const numbers = (d: Dataset, names: readonly string[]): AttributeColumn[] => d.attrs.filter((a) => a.kind === 'number' && names.includes(a.name.trim().toLowerCase()));
const DOORS = new Set<string>(['doorOpen', 'doorClose', 'doorState']);
const eventColumn = (d: Dataset) => category(d, ['event']);

/** Columns that may still be in the files: read before `readRows`. */
export const teamColumns = (): string[] => ['event', 'target', 'other', 'object', 'health', 'kind', 'ai', 'round', 'doorAngle', 'missKind', 'stance', 'crouch', 'prone', 'alive', 'isAlive', 'is_alive'];

/** A shooter on foot: people with views and fights, in rounds or with recorded weapon holds or states. */
export function teamDataThere(d: Dataset | null): boolean {
  if (!d?.time || !d.personId || !d.yaw) return false;
  const ev = eventColumn(d);
  if (!ev || !ev.categories!.some((c) => ['kill', 'shot', 'hit'].includes(kindOfEvent(c) ?? ''))) return false;
  const c = personStateColumns(d);
  return !!c?.weapon || !!c?.flags.surrendered || !!c?.flags.cuffed || (mayHaveRounds(d) && (d.teamLabels.length > 1 || !!c?.side));
}

/** Data units a metre: Unreal's tables that only say a person's width of 60 are in centimetres. */
export function metresOf(d: Dataset): number {
  return !d.metresPerUnit && d.entitySize === 60 ? 100 : gameUnitsPerMetreOf(d);
}

/** The match with `session` in it (below 0: the first). */
export function* readRows(d: Dataset, session: number): SliceJob<Rows | null> {
  const time = d.time;
  const ids = d.personId;
  if (!time || !ids) return null;
  const plan = yield* roundPlanSteps(d);
  const deaths = yield* deathsSteps(d);
  const sid = d.sessionId;
  const rounds: Round[] = [];
  const sessionOf: number[] = [];
  /** A row's round: by its session, and in a match of one session by the time. */
  const wanted = new Map<number, Round[]>();
  const put = (s: number, r: Round) => {
    rounds.push(r);
    sessionOf.push(sid ? s : -1);
    wanted.set(s, [...(wanted.get(s) ?? []), r]);
  };
  if (plan) {
    const m = plan.matches.find((x) => x.rounds.some((r) => plan.rounds[r].session === session)) ?? plan.matches[0];
    for (const r of m?.rounds ?? []) {
      const i = plan.rounds[r];
      put(sid ? i.session : 0, { id: rounds.length, label: String(i.number), t0: i.live, t1: i.end });
    }
  }
  if (!rounds.length) {
    const s = sid ? Math.max(0, session) : 0;
    put(s, { id: 0, label: '', t0: d.sessionStart?.[s] ?? d.timeRange[0], t1: d.sessionEnd?.[s] ?? d.timeRange[1] });
  }
  const t0 = Math.min(...rounds.map((r) => r.t0));
  const t1 = Math.max(...rounds.map((r) => r.t1));
  let lo = 0;
  let hi = d.count;
  for (let a = 0, b = d.count; a < b; ) {
    const m = (a + b) >> 1;
    if (time[m] < t0) a = m + 1;
    else b = m;
    lo = a;
  }
  for (let a = lo, b = d.count; a < b; ) {
    const m = (a + b) >> 1;
    if (time[m] <= t1) a = m + 1;
    else b = m;
    hi = a;
  }

  const ev = eventColumn(d);
  const kindOf = ev ? ev.categories!.map((c) => KINDS.indexOf(kindOfEvent(c) as (typeof KINDS)[number])) : null;
  const sc = personStateColumns(d);
  const surrendered = numbers(d, SURRENDER_COLUMNS.filter((c) => !c.includes('fake')));
  const cuffed = numbers(d, CUFFED_COLUMNS);
  const down = numbers(d, DOWN_COLUMNS);
  const crouch = numbers(d, CROUCH_COLUMNS);
  const prone = numbers(d, PRONE_COLUMNS);
  const stance = category(d, ['stance', 'posture']);
  const stances = stance?.categories!.map((c) => (/crouch|duck|kneel/i.test(c) ? S_CROUCH : /prone|crawl|lying/i.test(c) ? S_PRONE : 0));
  const aiCol = numbers(d, ['ai', 'is_ai', 'isai', 'bot', 'is_bot'])[0] ?? null;
  const angle = numbers(d, ['doorangle', 'door_angle'])[0] ?? null;
  const health = numbers(d, ['health', 'hp'])[0] ?? null;
  const person = new Map<string, number>();
  d.personLabels.forEach((l, i) => l && person.set(l, i));
  const missCol = category(d, MISS);
  const others = OTHER.flatMap((name) => {
    const col = category(d, [name]);
    return col ? [{ col, at: rowReader(col), of: col.categories!.map((c) => person.get(c) ?? -1), miss: name === 'other' && missCol ? { at: rowReader(missCol), words: missCol.categories! } : null }] : [];
  });
  const doorCols = [category(d, OBJECT), ...others.map((x) => x.col)].filter((c): c is AttributeColumn => !!c).map((col) => ({ at: rowReader(col), words: col.categories! }));
  const doorNames: string[] = [];
  const doorIds = new Map<string, number>();
  const sideWord = sc?.side ? sc.side.col : null;
  const sides: Rows['sides'] = sideWord ? sideWord.categories!.map((c) => ({ name: c, word: sideOfWord(c) })) : d.teamLabels.map((c) => ({ name: c, word: sideOfWord(c) }));
  const upm = metresOf(d);
  // Row by row, never `data[row]`: that unpacks a column whole (`data/packed.ts`), and here 25 of them in one step.
  const evAt = ev ? rowReader(ev) : null;
  const sideAt = sideWord ? rowReader(sideWord) : null;
  const angleAt = angle ? rowReader(angle) : null;
  const aiAt = aiCol ? rowReader(aiCol) : null;
  const healthAt = health ? rowReader(health) : null;
  const flagsAt = [...surrendered.map((a) => ({ at: rowReader(a), bit: S_SURRENDERED })), ...cuffed.map((a) => ({ at: rowReader(a), bit: S_CUFFED })), ...down.map((a) => ({ at: rowReader(a), bit: S_DOWN })), ...prone.map((a) => ({ at: rowReader(a), bit: S_PRONE }))];
  // Some games write how far somebody is down, 0 to 1.
  const crouchAt = crouch.map((a) => rowReader(a));
  const stanceAt = stance ? rowReader(stance) : null;
  const wordsAt = (sc?.words ?? []).map((w) => ({ at: rowReader(w.col), states: w.states }));
  const holdAt = sc?.weapon ? rowReader(sc.weapon.col) : null;
  const things = sideWord ? new Set(sideWord.categories!.flatMap((c, i) => (/^(object|mission|world|vehicle|drone)$/i.test(c) ? [i] : []))) : null;

  // First the rows wanted, then their values.
  let n = 0;
  let since = performance.now();
  const pick = new Uint32Array(hi - lo);
  const roundOf = new Uint16Array(hi - lo);
  for (let i = lo; i < hi; i++) {
    if (i % LOOK === LOOK - 1 && performance.now() - since > STEP_MS) {
      yield;
      since = performance.now();
    }
    const list = wanted.get(sid ? sid[i] : 0);
    if (!list) continue;
    const t = time[i];
    const r = list.length === 1 ? (t >= list[0].t0 && t <= list[0].t1 ? list[0] : undefined) : list.find((x) => t >= x.t0 && t <= x.t1);
    if (!r) continue;
    const what = kindOf ? kindOf[evAt!(i)] : 0;
    if (what < 0) continue;
    // A door's own rows have nobody: the game's squad opens doors without a name on it.
    if (!DOORS.has(KINDS[what]) && ((things && things.has(sideAt!(i))) || !d.personLabels[ids[i]])) continue;
    roundOf[n] = r.id;
    pick[n++] = i;
  }
  const out: Rows = {
    n,
    t: new Float32Array(n),
    p: new Float32Array(n * 3),
    yaw: new Float32Array(n),
    pitch: new Float32Array(n),
    person: new Uint32Array(n),
    side: new Uint16Array(n),
    round: roundOf.slice(0, n),
    kind: new Uint8Array(n),
    other: new Int32Array(n).fill(-1),
    door: new Int32Array(n).fill(-1),
    turn: new Float32Array(n).fill(NaN),
    state: new Uint8Array(n),
    hold: new Uint8Array(n),
    ai: new Uint8Array(n),
    names: d.personLabels.slice(),
    sides: sides.length ? sides : [{ name: '', word: null }],
    doorNames,
    rounds,
    sessionOf,
    back: [],
    hasStates: surrendered.length + cuffed.length > 0,
    hasHold: !!sc?.weapon,
    upm,
  };
  // One match is read, and a player may have died in others too.
  const match = n ? matchOfRow(d, pick[0]) : 0;
  for (let q = 0; q + 1 < deaths.start.length; q++)
    for (let k = deaths.start[q]; k < deaths.start[q + 1]; k++) {
      const t = deaths.to[k];
      if (Number.isFinite(t) && inMatch(deaths, k, match)) for (const x of rounds) if (deaths.from[k] >= x.t0 && t <= x.t1) out.back.push([x.id, q, t]);
    }
  const { px, py, pz, yaw, pitch, teamId } = d;
  for (let k = 0; k < n; k++) {
    if (k % LOOK === LOOK - 1 && performance.now() - since > STEP_MS) {
      yield;
      since = performance.now();
    }
    const i = pick[k];
    out.t[k] = time[i];
    out.p[k * 3] = px[i] / upm;
    out.p[k * 3 + 1] = py[i] / upm;
    out.p[k * 3 + 2] = pz[i] / upm;
    out.yaw[k] = yaw ? yaw[i] : NaN;
    out.pitch[k] = pitch ? pitch[i] : 0;
    out.person[k] = ids[i];
    out.side[k] = sideAt ? sideAt(i) : teamId ? teamId[i] : 0;
    let kind = kindOf ? kindOf[evAt!(i)] : 0;
    if (KINDS[kind] === 'doorState' && angleAt) out.turn[k] = (angleAt(i) * Math.PI) / 180;
    if (KINDS[kind] === 'doorState') kind = KINDS.indexOf(angleAt && Math.abs(angleAt(i)) > AJAR ? 'doorOpen' : 'doorClose');
    out.kind[k] = kind;
    if (kind) {
      for (const { col, at, of, miss } of others) {
        const word = at(i);
        if (!col.categories![word] || miss?.words[miss.at(i)]) continue;
        out.other[k] = of[word] ?? -1;
        break;
      }
      if (KINDS[kind] === 'doorOpen' || KINDS[kind] === 'doorClose') {
        const c = doorCols.map((x) => x.words[x.at(i)]).find((x) => x);
        if (c) {
          const name = doorName(c);
          let id = doorIds.get(name);
          if (id === undefined) {
            id = doorNames.length;
            doorNames.push(name);
            doorIds.set(name, id);
          }
          out.door[k] = id;
        }
      }
      continue;
    }
    if (aiAt && aiAt(i) > 0) out.ai[k] = 1;
    let s = 0;
    for (const f of flagsAt) if (f.at(i) > 0) s |= f.bit;
    for (const at of crouchAt) if (at(i) > 0.5) s |= S_CROUCH;
    if (stances) s |= stances[stanceAt!(i)] ?? 0;
    if (health && healthAt!(i) <= 0 && health.max > 0) s |= S_DOWN;
    for (const w of wordsAt) if (w.states[w.at(i)] === 'dead') s |= S_DOWN;
    out.state[k] = s;
    if (sc?.weapon) {
      const h = sc.weapon.holds[holdAt!(i)];
      // Pointed where one looks: aimed or at the hip. Low, high ready and put away point elsewhere.
      out.hold[k] = h === 'ads' || h === 'hip' ? HOLD.up : h === 'low' || h === 'high' ? HOLD.down : h === 'holstered' ? HOLD.none : HOLD.unknown;
    }
  }
  return out;
}

export const rowsBuffers = (r: Rows): ArrayBuffer[] => [r.t, r.p, r.yaw, r.pitch, r.person, r.side, r.round, r.kind, r.other, r.door, r.turn, r.state, r.hold, r.ai].map((a) => a.buffer as ArrayBuffer);
