/**
 * Influences from the columns a file has already: a soldier's stance, sights, stun, wounds, stamina, suppression, said row
 * by row by the recorder. The spans the converters of other games write into a match's side file, made here while reading, so
 * the files the user has need no second conversion. Only for the games listed in `GAMES`; what a converter wrote of the same
 * id counts instead (`store.ts`).
 *
 * Nothing is guessed: a state counts from the row that says it to the row that says otherwise, a row that says nothing changes
 * nothing. Which way a state works is stated only where it is in the word itself (stunned, reloading) or where the
 * game's makers say so; else the effect is 0, "not said". No size is given: no file of these games holds one.
 *
 * What an aircraft pulls (`highGSpans`) is worked out from its track, one aircraft at a time and only when asked for.
 */

import { columnsPending, columnsRead } from '../data/columnWant';
import { type FlightSeries, flightSeriesSoon, personRowsSteps } from '../data/flight';
import { cell, rowReader } from '../data/packed';
import { positionRows } from '../data/positionRows';
import { sliceBudget, sliced, WAIT, type SliceJob } from '../data/slices';
import { postureColumns, stanceCode } from '../figures/personMotion';
import type { AttributeColumn, Dataset } from '../state/types';
import { registerInfluenceSource, type InfluenceEffect, type InfluenceSpan } from './types';

interface State {
  id: string;
  name: string;
  kind: string;
  effect: InfluenceEffect;
  /** How strong it is, 0 to 1. */
  level?: number;
}

/**
 * States of which a person is in one at a time: which one a row says (an index into `states`), `OFF` none, `UNSAID` nothing;
 * `held` is the one they are in.
 */
interface Group {
  states: State[];
  read: (row: number, held: number) => number;
}

const OFF = -1;
const UNSAID = -2;

const state = (id: string, name: string, kind: string, effect: InfluenceEffect = 0): State => ({ id, name, kind, effect });

const CROUCHED = state('crouched', 'Crouched', 'stance');
const PRONE = state('prone', 'Prone', 'stance');
const LEANING = state('leaning', 'Leaning', 'stance');
const ADS = state('ads', 'Aiming through the sights', 'stance');
const DEPLOYED = state('deployed', 'Weapon rested or on its bipod', 'stance');
const SPRINTING = state('sprinting', 'Sprinting', 'movement');
const RELOADING = state('reloading', 'Reloading', 'status', -1);
const BLEEDING = state('bleeding', 'Bleeding', 'status');
const WOUNDED = state('wounded', 'Wounded', 'damage');
const STAMINA = state('stamina', 'Stamina', 'load');
const SUPPRESSED = state('suppressed', 'Under suppressing fire', 'status');
// Ready or Not's own stun kinds; one it names no kind for, or a kind not listed, is `stunned`.
const STUNS: [RegExp, State][] = [
  [/flash/i, state('flashed', 'Flashbanged', 'status', -1)],
  [/gas/i, state('gassed', 'Gassed', 'status', -1)],
  [/tas/i, state('tased', 'Tased', 'status', -1)],
  [/pepper/i, state('peppered', 'Pepper-sprayed', 'status', -1)],
  [/(?:)/, state('stunned', 'Stunned', 'status', -1)],
];

const column = (d: Dataset, name: string, kind: AttributeColumn['kind']) => d.attrs.find((a) => a.kind === kind && a.name.trim().toLowerCase() === name.toLowerCase()) ?? null;

/** Crouched or lying, by the same columns and words the figures move by. */
function stance(d: Dataset): Group | null {
  const c = postureColumns(d);
  if (!c || (!c.stance && !c.crouch && !c.prone)) return null;
  // Words alone (`stance`) or a flag beside them, which speaks where the word is empty.
  const flag = c.crouch;
  return {
    states: [CROUCHED, PRONE],
    read: (r) => {
      const code = stanceCode(c, r);
      if (code !== null) return code === 1 ? 0 : code === 2 ? 1 : OFF;
      const f = flag ? flag(r) : NaN;
      return f >= 0.5 ? 0 : f >= 0 ? OFF : UNSAID;
    },
  };
}

/** A flag: 1 yes, 0 no, below 0 or empty not said. */
function flag(d: Dataset, name: string, s: State): Group | null {
  const a = column(d, name, 'number');
  if (!a) return null;
  const read = rowReader(a);
  return { states: [s], read: (r) => ((v) => (v > 0 ? 0 : v === 0 ? OFF : UNSAID))(read(r)) };
}

/**
 * A share, 1 (or 0, `rest`) being the usual state: on while it is anything else, a span a tenth. A tenth holds until the
 * share is a whole one from it, so one trembling round a border is one span.
 */
function share(d: Dataset, name: string, s: State, rest: 0 | 1): Group | null {
  const a = column(d, name, 'number');
  if (!a) return null;
  const read = rowReader(a);
  return {
    states: Array.from({ length: 11 }, (_, k) => ({ ...s, level: k / 10 })),
    read: (r, held) => {
      const v = read(r) * 10;
      if (!(v >= 0)) return UNSAID;
      const level = held === OFF ? rest * 10 : held;
      const next = Math.abs(v - level) < 1 - 1e-4 ? level : Math.min(10, Math.round(v));
      return next === rest * 10 ? OFF : next;
    },
  };
}

/** A word column: which state each of its words says. */
function words(d: Dataset, name: string, states: State[], of: (word: string) => number): Group | null {
  const a = column(d, name, 'category');
  if (!a) return null;
  const codes = (a.categories ?? []).map((w) => of(w.trim()));
  const read = rowReader(a);
  return { states, read: (r) => codes[read(r)] ?? UNSAID };
}

/** One of the words joined by "+" in a column (Reforger's `states`): there or not. */
const joined = (d: Dataset, name: string, word: string, s: State) => words(d, name, [s], (w) => (w.split('+').includes(word) ? 0 : OFF));

/** Ready or Not's `stunned`, told apart by `stunType`, which stays on the rows after it is over. */
function stuns(d: Dataset): Group | null {
  const on = column(d, 'stunned', 'number');
  if (!on) return null;
  const type = column(d, 'stunType', 'category');
  const read = rowReader(on);
  const code = (type?.categories ?? []).map((w) => STUNS.findIndex(([re]) => re.test(w)));
  return {
    states: STUNS.map(([, s]) => s),
    read: (r) => ((v) => (v > 0 ? ((type && code[cell(type, r)]) ?? STUNS.length - 1) : v === 0 ? OFF : UNSAID))(read(r)),
  };
}

interface Game {
  /** The columns asked for, beside those of the stance (always loaded). */
  columns: string[];
  groups: (d: Dataset) => (Group | null)[];
  /** Whether a person is out (dead, unconscious) at a row: every state of theirs ends there. */
  out: (d: Dataset) => ((row: number) => boolean) | null;
}

const no = () => null;

function outBy(d: Dataset, name: string, dead: (word: string) => boolean): ((row: number) => boolean) | null {
  const a = column(d, name, 'category');
  if (!a) return null;
  const is = (a.categories ?? []).map((w) => dead(w.trim()));
  const read = rowReader(a);
  return (r) => is[read(r)] === true;
}

/** By the game's name in the file, letters and digits alone. */
const GAMES: Record<string, Game> = {
  readyornot: {
    columns: ['aiming', 'leaning', 'stunned', 'stunType', 'healthStatus', 'health', 'reloading'],
    groups: (d) => [
      stance(d),
      flag(d, 'leaning', LEANING),
      flag(d, 'aiming', ADS),
      stuns(d),
      words(d, 'healthStatus', [WOUNDED], (w) => (/injured/i.test(w) ? 0 : w ? OFF : UNSAID)),
      flag(d, 'reloading', RELOADING),
    ],
    out: (d) => {
      const word = outBy(d, 'healthStatus', (w) => /dead|incapacitated/i.test(w));
      // One killed while down can stay "injured" in the word: no health left says it too.
      const health = column(d, 'health', 'number');
      const left = health && rowReader(health);
      return word || left ? (r) => word?.(r) === true || (!!left && left(r) <= 0) : null;
    },
  },
  // Files made before the reader wrote `influence` rows itself. Whose stance helps (a player's, not a bot's) is the reader's to say.
  squad: { columns: ['aiming'], groups: (d) => [stance(d), flag(d, 'aiming', ADS)], out: no },
  armareforger: {
    columns: ['states', 'unitStates', 'stamina', 'suppression', 'bleeding', 'alive'],
    groups: (d) => [
      stance(d),
      joined(d, 'states', 'leaning', LEANING),
      joined(d, 'states', 'ads', ADS),
      joined(d, 'states', 'weaponDeployed', DEPLOYED),
      joined(d, 'states', 'sprinting', SPRINTING),
      joined(d, 'states', 'reloading', RELOADING),
      joined(d, 'unitStates', 'wounded', WOUNDED),
      flag(d, 'bleeding', BLEEDING),
      share(d, 'stamina', STAMINA, 1),
      share(d, 'suppression', SUPPRESSED, 0),
    ],
    out: (d) => {
      const a = column(d, 'alive', 'number');
      const read = a && rowReader(a);
      return read && ((r) => read(r) === 0 || read(r) === 2);
    },
  },
};

const gameIn = (d: Dataset): Game | null => GAMES[(d.axes?.game ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')] ?? null;

/** Rows a step goes through. */
const STEP = 8192;
/** The longest a state counts past a person's last row, seconds: their next one would have come by then. */
const LAST_S = 1;

function* steps(d: Dataset, game: Game): SliceJob<InfluenceSpan[]> {
  if (sliceBudget.ms !== Infinity) while (columnsPending(game.columns)) yield WAIT;
  yield;
  const spans: InfluenceSpan[] = [];
  const { time, personId: pid, sessionId: sid } = d;
  const groups = game.groups(d).filter((g) => g !== null);
  if (!time || !pid || !groups.length) return spans;
  const out = game.out(d);
  const { own, ids } = positionRows(d);
  const G = groups.length;

  // Per person and match, a slot a group: the state it is in, since when, and the row that said so; and when their last two rows were.
  const slots = new Map<number, number>();
  const now: number[] = [];
  const since: number[] = [];
  const sinceRow: number[] = [];
  const last: number[] = [];
  const before: number[] = [];
  const close = (slot: number, g: number, to: number) => {
    const s = groups[g].states[now[slot]];
    now[slot] = OFF;
    // On and off within one instant is no span.
    if (to <= since[slot]) return;
    const row = sinceRow[slot];
    spans.push({
      row,
      session: sid ? sid[row] : 0,
      unit: d.personLabels[pid[row]] ?? '',
      person: pid[row],
      id: s.id,
      name: s.name,
      kind: s.kind,
      effect: s.effect,
      from: since[slot],
      to,
      by: '',
      bySlot: '',
      on: 'own',
      source: 'recorded',
      sizeSource: '',
      level: s.level ?? null,
      levelUnit: '',
      levelColumn: '',
      changes: [],
    });
  };

  const persons = Math.max(d.personLabels.length, 1);
  // Rows out of time order are read person by person, each person's own in order.
  const order = d.timeSorted ? null : (yield* personRowsSteps(d))?.rows;
  for (let i = 0; i < d.count; i++) {
    if ((i & (STEP - 1)) === STEP - 1) yield;
    const r = order ? order[i] : i;
    // An event's row says what happened, its state columns are empty or another's.
    if (own && ids && own[ids(r)] !== 1) continue;
    const key = (sid ? sid[r] : 0) * persons + pid[r];
    let base = slots.get(key);
    if (base === undefined) {
      slots.set(key, (base = now.length));
      for (let g = 0; g < G; g++) now.push(OFF), since.push(0), sinceRow.push(0);
      last.push(time[r]);
      before.push(time[r]);
    }
    const p = base / G;
    if (time[r] > last[p]) (before[p] = last[p]), (last[p] = time[r]);
    const gone = out?.(r) === true;
    for (let g = 0; g < G; g++) {
      const slot = base + g;
      const v = gone ? OFF : groups[g].read(r, now[slot]);
      if (v === UNSAID || v === now[slot]) continue;
      if (now[slot] !== OFF) close(slot, g, time[r]);
      if (v === OFF) continue;
      now[slot] = v;
      since[slot] = time[r];
      sinceRow[slot] = r;
    }
  }
  // Still on at a person's last row (they died, left, or the file ended): known until the next one would have come.
  for (let slot = 0; slot < now.length; slot++) {
    const p = Math.floor(slot / G);
    if (now[slot] !== OFF) close(slot, slot % G, last[p] + (Math.min(LAST_S, last[p] - before[p]) || LAST_S));
  }
  spans.sort((a, b) => a.from - b.from || a.row - b.row || (a.id < b.id ? -1 : 1));
  columnsRead(game.columns);
  return spans;
}

const made = new WeakMap<Dataset, InfluenceSpan[]>();
const jobs = new WeakMap<Dataset, SliceJob<InfluenceSpan[]>>();

/** The spans of a dataset: undefined while they are being worked out, null for a game not listed. */
export function stateSpans(d: Dataset): readonly InfluenceSpan[] | null | undefined {
  const game = gameIn(d);
  return game && d.time && d.personId ? sliced(made, jobs, d, () => steps(d, game)) : null;
}

registerInfluenceSource('states', stateSpans);

/** From how many g on a turn is listed as an influence: hard manoeuvring for any aircraft, passed in every dogfight. A line drawn here, no game's. */
export const HIGH_G = 4;
/** Two such turns less than this apart, seconds, are one. */
const G_GAP_S = 1;

/** The spans at `HIGH_G` or more in an aircraft's series, with the most it pulled as the level. */
export function highGOf(s: FlightSeries): Pick<InfluenceSpan, 'row' | 'from' | 'to' | 'level' | 'source'>[] {
  const g = s.values.g;
  const out: { row: number; from: number; to: number; level: number; source: 'recorded' | 'worked' }[] = [];
  if (!g) return out;
  const source = s.source.g === 'data' ? 'recorded' : 'worked';
  for (let i = 0; i < g.length; i++) {
    if (!(g[i] >= HIGH_G)) continue;
    const last = out[out.length - 1];
    if (last && s.time[i] - last.to <= G_GAP_S) {
      last.to = s.time[i];
      last.level = Math.max(last.level, g[i]);
    } else out.push({ row: s.rows[i], from: s.time[i], to: s.time[i], level: g[i], source });
  }
  // One sample alone is a jump in the recording, not a turn.
  return out.filter((x) => x.to > x.from);
}

/** The spans of each series: a label asks for them every frame. */
const turns = new WeakMap<FlightSeries, InfluenceSpan[]>();

/**
 * When an aircraft of any flight recording (DCS, IL-2, Tacview) pulled `HIGH_G` or more; null while its track is still being
 * worked out (ask again next frame). For aircraft alone: the caller knows what the unit is.
 */
export function highGSpans(d: Dataset, person: number, session = -1): InfluenceSpan[] | null {
  const s = flightSeriesSoon(d, person, session);
  if (!s) return null;
  const had = turns.get(s);
  if (had) return had;
  const spans = highGOf(s).map((x): InfluenceSpan => ({
    ...x,
    session: d.sessionId ? d.sessionId[x.row] : 0,
    unit: d.personLabels[person] ?? '',
    person,
    id: 'high-g',
    name: 'High G',
    kind: 'load',
    effect: 0,
    by: '',
    bySlot: '',
    on: 'own',
    sizeSource: '',
    levelUnit: 'g',
    levelColumn: '',
    changes: [],
  }));
  turns.set(s, spans);
  return spans;
}
