/**
 * What the table itself says of the rounds it holds, for every game with
 * rounds (CS2, Rainbow Six Siege, Valorant, anything whose sessions are rounds
 * or whose rows carry a round number): where each starts and ends, when its
 * preparation is over (CS2's freeze time, Siege's drone phase), who won it and
 * how, on which site, its kills, plant and defuse, who killed first, everyone's
 * kills and deaths, the score, where the sides swap and where overtime starts.
 * No match summary is needed; what a table does not say is left empty, never
 * guessed.
 *
 * Two shapes of data hold rounds: each round a session of its own (CS2's
 * `roundId` "<match> #NN"), or a session per match with a `round` column in it
 * (Siege). Both come out as one list. Worked out once a dataset, a slice a
 * frame (`roundPlanSteps`): a round change then only reads it.
 */

import type { AttributeColumn, Dataset } from '../state/types';
import { rowsOf } from '../state/lineage';
import { endReasonKey, outcomeColumns, roundNumberColumn, WINNER } from '../data/outcome';
import { TEAM_RAW } from '../data/teamSides';
import { roundsOf } from './rounds';
import { cell, keptReader, rowReader } from '../data/packed';

/** How a round ended, as the icon that says it: a Siege defuser is its bomb. */
export type RoundEndKind = 'elimination' | 'bomb' | 'defuse' | 'time' | 'objective' | 'surrender' | 'draw' | 'other';

export type RoundMarkKind = 'kill' | 'plant' | 'defuse' | 'bomb';

export interface RoundMark {
  kind: RoundMarkKind;
  time: number;
  /** The team of who did it, -1 where the row names none. */
  team: number;
  /** Who did it, by person id; -1 for nobody. */
  person: number;
}

export interface RoundInfo {
  /** Its place in `RoundPlan.rounds`. */
  id: number;
  /** The session it is, or is in; -1 for data without sessions. */
  session: number;
  /** Its number in the match, from 1. */
  number: number;
  /** The match it is of, as the data calls it. */
  match: string;
  /** The whole round, preparation included. */
  start: number;
  end: number;
  /** When the action starts; `start` where the data tells no preparation. */
  live: number;
  /** The team that won (an index into `teamLabels`), -1 where nobody did or the data does not say. */
  winner: number;
  /** Known to be won by nobody. */
  draw: boolean;
  /** How it ended in the data's own word, '' where it does not say. */
  reason: string;
  /** The bomb site or objective played, '' where not said. */
  site: string;
  first: { killer: number; victim: string; time: number } | null;
  marks: RoundMark[];
  /** Kills and deaths by person id; people with neither are not in it. */
  people: Map<number, [number, number]>;
  /** The two teams changed sides before this round. */
  swap: boolean;
  /** Played after the two halves. */
  overtime: boolean;
  /** Rounds won by each of the match's two teams (`RoundMatch.teams`) once this one is over; null where not known. */
  score: [number, number] | null;
  /** The same before it. */
  before: [number, number] | null;
}

export interface RoundMatch {
  id: string;
  /** Its rounds in order, by `RoundInfo.id`. */
  rounds: number[];
  /**
   * The two teams the score counts, by the name the data gives them; '' where it names none. A team is its
   * players: CS2's rows say T and CT, and the players of one are the other's after the swap.
   */
  teams: [string, string];
  /** For each round (as `rounds`), the team index the first and the second of them played as. */
  sides: [number, number][];
  /** For each round, what the first and the second of them played as by the data's own word ("attack", "CT"); '' where it does not say. */
  plays: [string, string][];
  /** Rounds in a half, by the first swap; 0 where none is seen. */
  half: number;
}

export interface RoundPlan {
  rounds: RoundInfo[];
  matches: RoundMatch[];
  /** Each round is a session of its own; else the rounds are stretches of a match's session. */
  ownSessions: boolean;
  /** Whether any round has a preparation to skip. */
  prepared: boolean;
}

/** Whether a word says attack or defence ("T", "CT", "attack", "Defenders"); null for any other. */
export function roleOf(word: string): 'attack' | 'defence' | null {
  const w = word.trim().toLowerCase();
  return /^(t|terrorists?|attack(ers?|ing)?|offen[cs]e)$/.test(w) ? 'attack' : /^(ct|counter[- _]?terrorists?|defen[cs]e|defend(ers?|ing))$/.test(w) ? 'defence' : null;
}

/** Rows gone through between yields. */
const STEP_ROWS = 1 << 16;

const PHASE = /^(phase|round.?phase|round.?state|game.?phase)$/i;
/** The words for a preparation: CS2's freeze time, Siege's drone phase, Valorant's buy phase. */
const PREPARATION = /^(freeze|freeze.?time|prep(aration)?(.?phase)?|buy(.?(phase|time))?|setup|drone(.?phase)?|pick(.?phase)?|planning|pre.?round|warm.?up)$/i;
const SITE = /^(site|bomb.?site|plant.?site|objective.?site)$/i;
const PLACE = /^(place|callout|area|location|room)$/i;
const OTHER = /^(other|victim|target|killed)$/i;
/** What the team plays as this half (Siege's attack and defence), where the team column says who they are. */
const SIDE_NAME = /^(team.?)?(side|role)$/i;
/** A name for the team that stays with its players through a swap: before a side (T, CT) or an index. */
const TEAM_NAME = /^(team.?name|team|clan|clan.?name)$/i;

const KILL = /^(kill|kills|killed_other|frag|player_kill)$/i;
const DEATH = /^(death|died|dead|killed|player_death)$/i;
const PLANT = /^(plant|planted|(bomb|spike|defuser)[ _-]?plant(ed)?|plant[ _-]?(end|done|complete))$/i;
const DEFUSE = /^(defuse|defused|(bomb|spike)[ _-]?defused?|defuser[ _-]?(disabled|destroyed)|disabled?)$/i;
const BOMB = /^(explode|exploded|detonat(e|ed|ion)|(bomb|spike|defuser)[ _-]?(explode[sd]?|detonat(e|ed|ion)))$/i;

const EVENT = /^events?( ?type| ?kind)?$/i;

/** The kind of a round's end, for its icon; null for a word nobody knows. */
export function roundEndKind(reason: string): RoundEndKind | null {
  const r = reason.trim();
  if (!r) return null;
  // Siege's own words: its bomb is a defuser that the attackers plant and the defenders disable.
  if (/defuser.*(disabled|destroyed)/i.test(r)) return 'defuse';
  if (/defuser.*(detonat|planted|explo)/i.test(r)) return 'bomb';
  if (/^eliminat/i.test(r)) return 'elimination';
  const key = endReasonKey(r);
  switch (key) {
    case 'elimination':
    case 'bomb':
    case 'defuse':
    case 'time':
    case 'objective':
    case 'surrender':
    case 'draw':
      return key;
    case null:
      return null;
    default:
      return 'other';
  }
}

const plans = new WeakMap<Dataset, RoundPlan | null>();

/** The plan of `d`'s rounds once it is worked out: undefined before, null for data without rounds. */
export function roundPlanReady(d: Dataset | null): RoundPlan | null | undefined {
  return d ? plans.get(rowsOf(d)) : null;
}

/** The plan now, worked out whole if need be: for tests and tools. */
export function roundPlan(d: Dataset): RoundPlan | null {
  const g = roundPlanSteps(d);
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}

/** Whether `d` may hold rounds, told without going through its rows. */
export function mayHaveRounds(d: Dataset | null): boolean {
  if (!d?.time) return false;
  const ready = roundPlanReady(d);
  if (ready !== undefined) return ready !== null;
  if (roundsOf(d)) return true;
  const col = roundNumberColumn(d);
  // 1 throughout: a game without rounds (`data/outcome.ts`).
  return !!col && (col.kind === 'category' ? (col.categories?.length ?? 0) > 1 : col.max > col.min);
}

/** The round that `t` falls in, of the rounds `ids` (in order): in a gap between two, the one it leads to; -1 for none. */
export function roundAt(plan: RoundPlan, ids: readonly number[], t: number): number {
  for (const id of ids) if (t <= plan.rounds[id].end) return id;
  return ids.length ? ids[ids.length - 1] : -1;
}

/** The match a round is of. */
export function matchOfRound(plan: RoundPlan, id: number): RoundMatch | null {
  const r = plan.rounds[id];
  return r ? (plan.matches.find((m) => m.id === r.match) ?? null) : null;
}

/** Works out the plan, a millisecond or so at a time. */
export function* roundPlanSteps(d: Dataset): Generator<void, RoundPlan | null, void> {
  const at = rowsOf(d);
  const hit = plans.get(at);
  if (hit !== undefined) return hit;
  const out = mayHaveRounds(d) ? yield* build(d) : null;
  const had = plans.get(at);
  if (had !== undefined) return had;
  plans.set(at, out);
  return out;
}

/** Which round each row is of: a slot per session, or per session and round number; -1 for a row of no round. */
interface RoundSlots {
  slotOf: (row: number) => number;
  slots: number;
  /** The match (session, or the label before "#NN") and number of a slot. */
  of: (slot: number) => { session: number; number: number; match: string } | null;
}

function roundSlots(d: Pick<Dataset, 'sessionId' | 'sessionLabels' | 'roleColumns' | 'attrs'>): RoundSlots | null {
  const own = roundsOf(d);
  const sessions = d.sessionId && d.sessionLabels.length ? d.sessionLabels.length : 0;
  if (own) {
    const ids = d.sessionId!;
    return { slotOf: (i) => ids[i], slots: sessions, of: (s) => (own[s] ? { session: s, number: own[s].number, match: own[s].match } : null) };
  }
  const col = roundNumberColumn(d);
  if (!col) return null;
  const numbers = col.kind === 'category' ? col.categories!.map((c) => Number(/\d+/.exec(c)?.[0] ?? NaN)) : null;
  const per = Math.floor(numbers ? Math.max(0, ...numbers.filter(Number.isFinite)) : col.max) + 1;
  const slots = Math.max(1, sessions) * per;
  // Not a round number after all (an id): nothing to step through.
  if (!(slots > 0 && slots <= 1 << 20)) return null;
  const read = keptReader(col);
  const ids = sessions ? d.sessionId : null;
  return {
    slots,
    slotOf: (i) => {
      const v = numbers ? numbers[read(i)] : read(i);
      return v >= 1 && v < per ? (ids ? ids[i] : 0) * per + Math.floor(v) : -1;
    },
    of: (s) => {
      const session = sessions ? Math.floor(s / per) : -1;
      return { session, number: s % per, match: session >= 0 ? d.sessionLabels[session] : '' };
    },
  };
}

type Find = (p: RegExp) => AttributeColumn | null;

function* build(d: Dataset): Generator<void, RoundPlan | null, void> {
  const time = d.time!;
  const cat: Find = (p) => d.attrs.find((a) => a.kind === 'category' && a.categories && p.test(a.name.trim())) ?? null;
  const own = roundsOf(d);
  const which = roundSlots(d);
  if (!which) return null;
  const { slots, slotOf } = which;

  const phaseCol = cat(PHASE);
  const phaseIds = phaseCol ? rowReader(phaseCol) : undefined;
  // 1 a preparation, 2 the action or what follows it, 0 not said.
  const phases = phaseCol ? phaseCol.categories!.map((c) => (!c.trim() ? 0 : PREPARATION.test(c.trim()) ? 1 : 2)) : null;
  // CS2's clock counts from the end of the freeze time: below zero is the preparation, in a table without a phase.
  const clockCol = phases ? null : (d.attrs.find((a) => a.kind !== 'category' && /^round.?time$/i.test(a.name.trim()) && a.min < 0) ?? null);
  const { round: wonCol, reason: reasonCol } = outcomeColumns(d);
  const winnerCol = wonCol ? null : cat(WINNER);
  const siteCol = cat(SITE);
  const placeCol = cat(PLACE);
  const otherCol = cat(OTHER);
  const eventCol = cat(EVENT);
  const teams = d.teamLabels.length;
  // Rows of nobody's (a bullet hole, the bomb on the ground) stand in a team of their own: no player's team.
  const playing = d.teamLabels.map((l) => !/^(-1|none|unknown|neutral|spectators?)?$/i.test(l.trim()));
  const nameless = d.personLabels.map((l) => !l.trim());
  const nameCol = nameColumn(d, TEAM_NAME);
  // Teams put together by who they are (data/teamGroups.ts): the data's own column still says T and CT.
  const sideCol = nameColumn(d, SIDE_NAME) ?? d.attrs.find((a) => a.name === TEAM_RAW && a.categories?.some((c) => roleOf(c))) ?? null;
  const kinds = eventCol
    ? eventCol.categories!.map((c) => {
        const l = c.split(':')[0].trim();
        return KILL.test(l) ? 1 : DEATH.test(l) ? 2 : PLANT.test(l) ? 3 : DEFUSE.test(l) ? 4 : BOMB.test(l) ? 5 : 0;
      })
    : null;
  const deathsSaid = !!kinds?.includes(2);
  const eventIds = eventCol ? rowReader(eventCol) : undefined;

  const start = new Float64Array(slots).fill(Infinity);
  const end = new Float64Array(slots).fill(-Infinity);
  const live = new Float64Array(slots).fill(Infinity);
  const prepared = new Uint8Array(slots);
  const wins = teams ? new Float64Array(slots * teams) : null;
  const seen = teams ? new Float64Array(slots * teams) : null;
  const reason = new Int32Array(slots).fill(-1);
  const site = new Int32Array(slots).fill(-1);
  const winnerName = new Int32Array(slots).fill(-1);
  const events: { slot: number; kind: number; row: number }[] = [];
  /** Which team each person of a round is on, and what the data calls it there. */
  const sideOf = new Map<number, Map<number, number>>();
  const named = new Map<string, number>();
  const played = new Map<string, number>();
  const count = (into: Map<string, number>, col: AttributeColumn | null, at: string, i: number): void => {
    const n = col?.categories![cell(col, i)];
    if (n) into.set(at + n, (into.get(at + n) ?? 0) + 1);
  };
  let lastSlot = -1;
  let lastPerson = -1;
  let lastTeam = -1;

  for (let i = 0; i < d.count; i++) {
    if ((i & (STEP_ROWS - 1)) === STEP_ROWS - 1) yield;
    const s = slotOf(i);
    if (s < 0 || s >= slots) continue;
    const t = time[i];
    if (t < start[s]) start[s] = t;
    if (t > end[s]) end[s] = t;
    const phase = phases ? phases[phaseIds!(i)] : clockCol ? (cell(clockCol, i) < 0 ? 1 : 2) : 0;
    if (phase === 1) prepared[s] = 1;
    else if (phase === 2 && t < live[s]) live[s] = t;
    const team = d.teamId ? d.teamId[i] : -1;
    if (team >= 0 && team < teams) {
      if (wonCol) {
        const w = cell(wonCol, i);
        if (w === w && phase !== 1) {
          seen![s * teams + team]++;
          if (w >= 0.5) wins![s * teams + team]++;
        }
      }
      const p = d.personId ? d.personId[i] : -1;
      // Rows come in runs of one person mostly: the maps are asked when either changes.
      if (p >= 0 && (p !== lastPerson || s !== lastSlot || team !== lastTeam) && playing[team] && !nameless[p]) {
        let m = sideOf.get(s);
        if (!m) sideOf.set(s, (m = new Map()));
        // The last team said in the round: CS2 changes the sides while the freeze time of the new half runs.
        m.set(p, team);
        count(named, nameCol, `${s}|${team}|`, i);
        count(played, sideCol, `${s}|${team}|`, i);
        lastPerson = p;
        lastTeam = team;
        lastSlot = s;
      }
    }
    if (reasonCol && reason[s] < 0 && reasonCol.categories![cell(reasonCol, i)]) reason[s] = cell(reasonCol, i);
    if (winnerCol && winnerName[s] < 0 && winnerCol.categories![cell(winnerCol, i)]) winnerName[s] = cell(winnerCol, i);
    if (siteCol && site[s] < 0 && siteCol.categories![cell(siteCol, i)]) site[s] = cell(siteCol, i);
    if (kinds) {
      const k = kinds[eventIds!(i)];
      if (k) events.push({ slot: s, kind: k, row: i });
    }
  }
  yield;

  // The rounds there are, by match and number.
  const filled: { slot: number; session: number; number: number; match: string }[] = [];
  for (let s = 0; s < slots; s++) {
    const r = end[s] >= start[s] ? which.of(s) : null;
    if (r) filled.push({ slot: s, ...r });
  }
  // One round and no more, told by a column: a game without rounds.
  if (!filled.length || (!own && filled.length < 2)) return null;
  const order = new Map<string, number>();
  for (const f of filled) if (!order.has(f.match)) order.set(f.match, order.size);
  filled.sort((a, b) => order.get(a.match)! - order.get(b.match)! || a.number - b.number || a.session - b.session);

  const rounds: RoundInfo[] = [];
  const idOf = new Map<number, number>();
  for (const f of filled) {
    const s = f.slot;
    idOf.set(s, rounds.length);
    const from = start[s];
    const action = prepared[s] && Number.isFinite(live[s]) && live[s] > from ? live[s] : from;
    let winner = -1;
    let draw = false;
    if (wins && seen) {
      let best = 0;
      let said = 0;
      for (let g = 0; g < teams; g++) {
        const n = seen[s * teams + g];
        if (!n) continue;
        said++;
        const share = wins[s * teams + g] / n;
        if (share > 0.5 && share > best) {
          best = share;
          winner = g;
        }
      }
      draw = winner < 0 && said > 1;
    }
    if (winnerName[s] >= 0) {
      const w = winnerCol!.categories![winnerName[s]].trim().toLowerCase();
      winner = d.teamLabels.findIndex((l) => l.trim().toLowerCase() === w);
    }
    const word = reason[s] >= 0 ? reasonCol!.categories![reason[s]] : '';
    if (roundEndKind(word) === 'draw') {
      draw = true;
      winner = -1;
    }
    rounds.push({
      id: rounds.length,
      session: f.session,
      number: f.number,
      match: f.match,
      start: from,
      end: end[s],
      live: action,
      winner,
      draw,
      reason: word,
      site: site[s] >= 0 ? siteCol!.categories![site[s]] : '',
      first: null,
      marks: [],
      people: new Map(),
      swap: false,
      overtime: false,
      score: null,
      before: null,
    });
  }
  yield;

  // The events, in time order: who killed first, the plant's site, everyone's kills and deaths.
  events.sort((a, b) => time[a.row] - time[b.row]);
  const victimIds = otherCol ? personsByLabel(d, otherCol) : null;
  const killsSaid = !!kinds?.includes(1);
  for (let i = 0; i < events.length; i++) {
    if ((i & 0x3fff) === 0x3fff) yield;
    const { slot, kind, row } = events[i];
    const r = rounds[idOf.get(slot)!];
    if (!r) continue;
    const person = d.personId ? d.personId[row] : -1;
    const team = d.teamId ? d.teamId[row] : -1;
    const add = (p: number, k: 0 | 1) => {
      if (p < 0) return;
      const n = r.people.get(p) ?? [0, 0];
      n[k]++;
      r.people.set(p, n);
    };
    if (kind === 1) {
      const other = otherCol ? cell(otherCol, row) : -1;
      r.marks.push({ kind: 'kill', time: time[row], team, person });
      r.first ??= { killer: person, victim: other >= 0 ? (otherCol!.categories![other] ?? '') : '', time: time[row] };
      add(person, 0);
      if (!deathsSaid && other >= 0) add(victimIds![other], 1);
    } else if (kind === 2) {
      add(person, 1);
      // A table that says a player's death and not who did it: the deaths are the marks.
      if (!killsSaid) r.marks.push({ kind: 'kill', time: time[row], team: -1, person: -1 });
    } else {
      r.marks.push({ kind: kind === 3 ? 'plant' : kind === 4 ? 'defuse' : 'bomb', time: time[row], team, person });
      // CS2 names the zone the planter stood in ("BombsiteB"), not a site.
      if (kind === 3 && !r.site && placeCol) r.site = /bomb.?site.?([a-c])\b/i.exec(placeCol.categories![cell(placeCol, row)] ?? '')?.[1]?.toUpperCase() ?? '';
    }
  }
  yield;

  const slotById = new Map([...idOf].map(([s, id]) => [id, s]));
  const matches: RoundMatch[] = [];
  for (const r of rounds) {
    let m = matches[matches.length - 1];
    if (!m || m.id !== r.match) matches.push((m = { id: r.match, rounds: [], teams: ['', ''], sides: [], plays: [], half: 0 }));
    m.rounds.push(r.id);
  }
  const nobody = new Map<number, number>();
  /** What most of a team's players in a round are called in `from`. */
  const most = (from: Map<string, number>) => (id: number, team: number): string => {
    let best = '';
    let n = 0;
    const head = `${slotById.get(id)!}|${team}|`;
    for (const [key, k] of from) if (k > n && key.startsWith(head)) [best, n] = [key.slice(head.length), k];
    return best;
  };
  for (const m of matches) {
    yield;
    score(m, rounds, (id) => sideOf.get(slotById.get(id)!) ?? nobody, most(named), most(played));
  }
  return { rounds, matches, ownSessions: !!own, prepared: rounds.some((r) => r.live > r.start) };
}

/** A column that says more of the teams than the team column does: their names, or the side they play. */
function nameColumn(d: Dataset, name: RegExp): AttributeColumn | null {
  const role = d.roleColumns?.team?.trim().toLowerCase();
  return d.attrs.find((x) => x.kind === 'category' && x.categories && name.test(x.name.trim()) && x.name.trim().toLowerCase() !== role) ?? null;
}

/** Each category of a victim column as the person it names, -1 for none. */
function personsByLabel(d: Dataset, col: AttributeColumn): Int32Array {
  const by = new Map<string, number>();
  d.personLabels.forEach((l, i) => by.set(l, i));
  return Int32Array.from(col.categories!, (c) => by.get(c) ?? -1);
}

/**
 * The score of a match by its two teams, where the sides swap and where
 * overtime starts. A team is its players, told round by round by which side
 * most of them are on: a substitute changes nothing, a table without names of
 * the teams (T and CT, 0 and 1) needs none.
 */
function score(m: RoundMatch, rounds: RoundInfo[], sideOf: (id: number) => Map<number, number>, nameOf: (id: number, team: number) => string, playsAs: (id: number, team: number) => string): void {
  const roster = new Map<number, 0 | 1>();
  let pair: [number, number] | null = null;
  // Counted from the first round only: later ones say who won them, not what the score was.
  let now: [number, number] | null = rounds[m.rounds[0]].number === 1 ? [0, 0] : null;
  let expect = 1;
  let role = '';
  for (const id of m.rounds) {
    const r = rounds[id];
    const people = sideOf(id);
    const present = [...new Set(people.values())].sort((a, b) => a - b);
    let sides: [number, number] | null = pair;
    if (present.length === 2) {
      if (!pair) sides = [present[0], present[1]];
      else {
        // Votes: how many players stand where their team stood last, how many where the other did.
        let same = 0;
        let crossed = 0;
        for (const [p, g] of people) {
          const of = roster.get(p);
          if (of === undefined) continue;
          if (g === pair[of]) same++;
          else if (g === pair[1 - of]) crossed++;
        }
        if (crossed > same) sides = [pair[1], pair[0]];
      }
    }
    if (sides) {
      const as = playsAs(id, sides[0]);
      const theirs = playsAs(id, sides[1]);
      if ((pair && sides[0] !== pair[0]) || (as && role && as !== role && theirs === role)) {
        r.swap = true;
        if (!m.half) m.half = r.number - 1;
      }
      for (const [p, g] of people) if (g === sides[0] || g === sides[1]) roster.set(p, g === sides[0] ? 0 : 1);
      pair = sides;
      role = as || role;
    }
    m.sides.push(sides ?? [-1, -1]);
    m.plays.push(sides ? [playsAs(id, sides[0]), playsAs(id, sides[1])] : ['', '']);
    r.overtime = m.half > 0 && r.number > 2 * m.half;
    // A round missing from the file: the score after it is not known.
    if (r.number !== expect) now = null;
    expect = r.number + 1;
    r.before = now;
    if (now && sides && r.winner >= 0) now = r.winner === sides[0] ? [now[0] + 1, now[1]] : r.winner === sides[1] ? [now[0], now[1] + 1] : null;
    else if (!r.draw) now = null;
    r.score = now;
  }
  const at = m.sides.findIndex((s) => s[0] >= 0);
  if (at >= 0) m.teams = [nameOf(m.rounds[at], m.sides[at][0]), nameOf(m.rounds[at], m.sides[at][1])];
}
