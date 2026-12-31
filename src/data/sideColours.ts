/**
 * Which colour a team's side is known by: blue for BLUFOR, the Allies, the counter-terrorists, red for OPFOR, the
 * Axis, the attackers, and so on. The one place that says so, for every game, every list, chart and map, and the heat
 * in the browser and in the desktop app (the palettes' colours for these sides are in render/colors.ts, `SIDE_SLOTS`).
 *
 * A team's side colour comes, in this order, from:
 *
 *   1. a name that means one side everywhere (`Blue`, `BLUFOR`, `CT`, `Radiant`);
 *   2. what the recording states about the team - its `Color` column (Tacview), or the side of the map a converter
 *      declared (`mapSide` 1 blue, 2 red). It settles names that mean either: a flight recording's `Allies` are the
 *      red side and its `Enemies` the blue one, a shooter's `Allies` the blue one;
 *   3. the usual meaning of such a name where nothing is stated.
 *
 * Teams numbered by their side of the map (`data/teamSides.ts`, `1` and `2`) take the colour of the side their rows
 * had in the data, where that is one side in every match. Any other name - a number, a player's team name - has none
 * and keeps the colour of its place in the list.
 */
import type { AttributeColumn, Dataset } from '../state/types';
import { hasTeamSides, noteTeamSides, type SideColour } from '../render/colors';
import { rowReader } from './packed';

/** A side: the colour it is known by, and the name its spellings share. */
export interface Side {
  colour: SideColour;
  name: string;
  /** Whether the name means the same side in every game. */
  sure: boolean;
}

const side = (colour: SideColour, name: string, sure: boolean, words: string): [string, Side][] => words.split(' ').map((w) => [w.replace(/_/g, ' '), { colour, name, sure }]);

/** The names, as `plainName` leaves them. */
const SIDES = new Map<string, Side>([
  ...side('blue', 'blue', true, 'blue'),
  ...side('blue', 'blufor', true, 'blufor west'),
  ...side('blue', 'us', true, 'us usa'),
  ...side('blue', 'ct', true, 'ct counterterrorist counterterrorists counter_terrorist counter_terrorists'),
  ...side('blue', 'defence', true, 'defence defense defender defenders def'),
  ...side('blue', 'order', true, 'order'),
  ...side('blue', 'sapphire', true, 'sapphire'),
  ...side('blue', 'police', true, 'police swat'),
  ...side('blue', 'allies', false, 'allies allied ally friendly friendlies own'),
  ...side('red', 'red', true, 'red'),
  ...side('red', 'opfor', true, 'opfor east'),
  ...side('red', 'ussr', true, 'ussr soviet soviets'),
  ...side('red', 'attack', true, 'attack attacker attackers atk'),
  ...side('red', 'chaos', true, 'chaos'),
  ...side('red', 'dire', true, 'dire'),
  ...side('red', 'suspects', true, 'suspect suspects'),
  ...side('red', 'axis', false, 'axis'),
  ...side('red', 'enemies', false, 'enemies enemy hostile hostiles'),
  ...side('green', 'green', true, 'green'),
  ...side('green', 'independent', true, 'independent independents indfor indep guer guerrilla guerrillas resistance'),
  ...side('green', 'fia', true, 'fia'),
  ...side('green', 'radiant', true, 'radiant'),
  ...side('gold', 'gold', true, 'gold yellow'),
  ...side('gold', 't', true, 't terrorist terrorists'),
  ...side('gold', 'amber', true, 'amber'),
  ...side('violet', 'violet', true, 'violet purple'),
  ...side('violet', 'civilian', true, 'civ civs civilian civilians'),
  ...side('orange', 'orange', true, 'orange'),
  ...side('grey', 'neutral', true, 'neutral neutrals'),
]);

/** The words of the `Color` column. */
const STATED: Record<string, SideColour> = { blue: 'blue', red: 'red', green: 'green', yellow: 'gold', gold: 'gold', violet: 'violet', purple: 'violet', orange: 'orange', grey: 'grey', gray: 'grey' };

/** A name without case, `the`, `team` and `side`, `-` and `_` as spaces. */
function plainName(label: string): string {
  return label
    .toLowerCase()
    .replace(/[\s_-]+/g, ' ')
    .trim()
    .replace(/^the /, '')
    .replace(/^team /, '')
    .replace(/ (team|side)$/, '');
}

/** The side a team name means, or null where it means none. */
export function sideOfName(label: string): Side | null {
  return SIDES.get(plainName(label)) ?? null;
}

/** Rows read at most to learn what a recording states: every so-many-th one, as a team's rows all say the same. */
const SAMPLE = 1 << 16;
/** The share of a team's rows that must say the same. */
const AGREED = 0.9;

/** What a team's rows say in a column, by `read`: the value most of them have, or null where they do not agree. */
function agreed<T extends string>(d: Dataset, read: (row: number) => T | null): (T | null)[] {
  const n = d.teamLabels.length;
  const seen: (Map<T, number> | undefined)[] = new Array(n);
  const team = d.teamId!;
  const step = Math.max(1, Math.floor(d.count / SAMPLE));
  for (let r = 0; r < d.count; r += step) {
    const v = read(r);
    if (v === null || team[r] >= n) continue;
    const m = (seen[team[r]] ??= new Map());
    m.set(v, (m.get(v) ?? 0) + 1);
  }
  return Array.from({ length: n }, (_, t) => {
    let best: T | null = null;
    let most = 0;
    let all = 0;
    for (const [v, c] of seen[t] ?? []) {
      all += c;
      if (c > most) [best, most] = [v, c];
    }
    return most >= all * AGREED ? best : null;
  });
}

function words(d: Dataset, name: string): ((row: number) => string) | null {
  const a: AttributeColumn | undefined = d.attrs.find((x) => x.name === name && x.kind === 'category' && x.categories);
  if (!a) return null;
  const id = rowReader(a);
  return (row) => String(a.categories![id(row)] ?? '');
}

/**
 * Each team's side, by its place in `d.teamLabels`; null where it has none. `raw` is the column of the data's own
 * teams where a line-up numbered them (`TEAM_RAW`).
 */
export function sidesOfTeams(d: Dataset, raw = 'teamRaw'): (Side | null)[] {
  const named = d.teamLabels.map((l) => sideOfName(String(l)));
  if (!d.teamId || d.count === 0 || named.every((s) => s?.sure)) return named;

  const color = words(d, 'Color');
  const stated: (SideColour | null)[] = color ? agreed(d, (r) => STATED[color(r).trim().toLowerCase()] ?? null) : [];
  // A converter's map side counts for a name that means either side; a number keeps the colour of its place.
  if (named.some((s, t) => s && !s.sure && !stated[t])) {
    const from = words(d, 'mapSideFrom');
    const at = d.attrs.find((a) => a.name === 'mapSide');
    if (from && at) {
      const cell = rowReader(at);
      const value = (r: number) => (at.categories ? Number(at.categories[cell(r)]) : cell(r));
      const sides = agreed(d, (r) => (from(r) !== 'declared' ? null : value(r) === 1 ? 'blue' : value(r) === 2 ? 'red' : null));
      sides.forEach((s, t) => (stated[t] ??= named[t] && !named[t]!.sure ? s : null));
    }
  }
  const own = words(d, raw);
  const were = own && named.some((s, t) => !s && !stated[t]) ? agreed(d, (r) => sideOfName(own(r))?.name ?? null) : [];
  return named.map((s, t) => {
    if (s?.sure) return s;
    const colour = stated[t];
    if (colour) return { colour, name: s?.name ?? String(d.teamLabels[t]), sure: true };
    return s ?? (were[t] ? (byName.get(were[t]!) ?? null) : null);
  });
}

/** Has the teams of `d` drawn in their sides' colours, by whoever draws them. */
export function noteSides(d: Dataset): void {
  if (!hasTeamSides(d.teamLabels)) noteTeamSides(d.teamLabels, sidesOfTeams(d));
}

/** The same for names alone (a tile pyramid's channels, with no rows beside them). */
export function noteSideNames(names: readonly string[]): void {
  if (!hasTeamSides(names)) noteTeamSides(names, names.map(sideOfName));
}

const byName = new Map([...SIDES.values()].map((s) => [s.name, s]));
