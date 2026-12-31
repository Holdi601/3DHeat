/**
 * What a recording says of its people beyond their stance, the same for every game: how the weapon is held, what has
 * become of them (surrendered, cuffed, reported, cowering, dead) and whose side they are on. Read from columns named
 * the way recorders name them (Ready or Not's tables and others like them), as labels (`ui/replay/fields.ts`) and as
 * filters over the store's `filters` (`docs/stances.md`), so a filter here is the same filter the Filters page shows.
 */

import { CUFFED_COLUMNS, SURRENDER_COLUMNS, WEAPON_STATE_COLUMNS } from '../data/postureColumns';
import type { AttributeColumn, Dataset, FilterSpec } from '../state/types';
import { cell, rowReader } from '../data/packed';

/** How the weapon is held, carried at the hip being `hip`. */
export const WEAPON_HOLDS = ['ads', 'high', 'low', 'hip', 'holstered'] as const;
export type WeaponHold = (typeof WEAPON_HOLDS)[number];

/** What has become of a person. */
export const PERSON_STATES = ['surrendered', 'cuffed', 'reported', 'cowering', 'dead'] as const;
export type PersonState = (typeof PERSON_STATES)[number];

/** Whose side: the player's team (a player or a team mate run by the game), suspects, civilians. */
export const PERSON_SIDES = ['player', 'aiTeam', 'suspect', 'civilian'] as const;
export type PersonSide = (typeof PERSON_SIDES)[number];

/** A weapon-hold word as a `WeaponHold`; null for any other word. */
export function holdOf(word: string): WeaponHold | null {
  const w = String(word ?? '')
    .toLowerCase()
    .replace(/[^a-z]/g, '');
  if (!w) return null;
  if (w === 'ads' || w.startsWith('aim')) return 'ads';
  if (w.startsWith('high')) return 'high';
  if (w.startsWith('low')) return 'low';
  if (w.startsWith('holster') || w === 'stowed' || w === 'away') return 'holstered';
  if (w === 'ready' || w === 'hip' || w === 'drawn' || w === 'carry' || w === 'carried') return 'hip';
  return null;
}

/** Flag columns (1 yes, 0 no, below 0 not known) per state. */
const STATE_FLAGS: Record<PersonState, readonly string[]> = {
  surrendered: SURRENDER_COLUMNS.filter((c) => !c.includes('fake')),
  cuffed: CUFFED_COLUMNS,
  reported: ['reported', 'is_reported', 'isreported'],
  cowering: ['cowering', 'is_cowering', 'iscowering'],
  dead: ['dead', 'is_dead', 'isdead'],
};
/** Word columns whose words say a state: an AI's behaviour, a health status. */
const STATE_WORD_COLUMNS = ['behaviour', 'behavior', 'ai_state', 'aistate', 'healthstatus', 'health_status', 'lifestate', 'life_state'];
/** A state a word of those columns names; null for any other. */
export function stateOfWord(word: string): PersonState | null {
  const w = String(word ?? '')
    .toLowerCase()
    .replace(/^hs_/, '')
    .replace(/[^a-z]/g, '');
  if (!w) return null;
  if (w.startsWith('cower')) return 'cowering';
  if (w === 'dead' || w === 'killed') return 'dead';
  if (w === 'cuffed' || w === 'arrested' || w === 'restrained') return 'cuffed';
  if (w === 'surrendered' || w === 'surrendering' || w === 'handsup') return 'surrendered';
  if (w === 'reported') return 'reported';
  return null;
}

const SIDE_COLUMNS = ['side', 'faction', 'allegiance', 'role', 'kind'];
/** The side a side word names; null for any other (an object, a vehicle). */
export function sideOfWord(word: string): 'team' | 'suspect' | 'civilian' | null {
  const w = String(word ?? '')
    .toLowerCase()
    .replace(/[^a-z]/g, '');
  if (!w) return null;
  if (/^(officer|officers|swat|police|cop|player|players|friendly|friend|blufor|ally|allies)$/.test(w)) return 'team';
  if (/^(suspect|suspects|enemy|enemies|hostile|opfor|terrorist|criminal)$/.test(w)) return 'suspect';
  if (/^(civilian|civilians|hostage|hostages|neutral|bystander|innocent)$/.test(w)) return 'civilian';
  return null;
}
/** A flag that a row is run by the game, not a person playing. */
const AI_COLUMNS = ['ai', 'is_ai', 'isai', 'bot', 'is_bot', 'isbot'];

/** A column with one of these names, as the table spells it. */
function find(d: Dataset, names: readonly string[], kind?: AttributeColumn['kind']): AttributeColumn | null {
  for (const n of names) {
    const a = d.attrs.find((x) => x.name.trim().toLowerCase() === n && (!kind || x.kind === kind));
    if (a) return a;
  }
  return null;
}

/** What the recording has for each, found once per dataset. */
export interface PersonStateColumns {
  /** The weapon-hold word column, and each of its words as a hold. */
  weapon: { col: AttributeColumn; holds: (WeaponHold | null)[] } | null;
  /** Flag columns per state. */
  flags: Partial<Record<PersonState, AttributeColumn>>;
  /** Word columns and each of their words as a state. */
  words: { col: AttributeColumn; states: (PersonState | null)[] }[];
  /** The side word column and each of its words as a side. */
  side: {
    col: AttributeColumn;
    sides: ('team' | 'suspect' | 'civilian' | null)[];
  } | null;
  /** The flag that a row is run by the game. */
  ai: AttributeColumn | null;
  /** The game runs suspects or civilians too and flags them: a filter on the flag would take them out with the AI team mates. */
  aiOthers: boolean;
}

const found = new WeakMap<Dataset, PersonStateColumns | null>();

/** The columns people's states are read from; null where the recording has none. */
export function personStateColumns(d: Dataset): PersonStateColumns | null {
  const had = found.get(d);
  if (had !== undefined) return had;
  const w = find(d, WEAPON_STATE_COLUMNS, 'category');
  const weapon = w ? { col: w, holds: (w.categories ?? []).map(holdOf) } : null;
  const flags: PersonStateColumns['flags'] = {};
  for (const s of PERSON_STATES) {
    const a = find(d, STATE_FLAGS[s], 'number');
    if (a) flags[s] = a;
  }
  const words: PersonStateColumns['words'] = [];
  for (const n of STATE_WORD_COLUMNS) {
    const a = find(d, [n], 'category');
    if (!a) continue;
    const states = (a.categories ?? []).map(stateOfWord);
    if (states.some((x) => x)) words.push({ col: a, states });
  }
  const sc = find(d, SIDE_COLUMNS, 'category');
  const sides = sc ? (sc.categories ?? []).map(sideOfWord) : [];
  const side = sc && sides.filter((x) => x).length > 0 ? { col: sc, sides } : null;
  const ai = find(d, AI_COLUMNS, 'number');
  let aiOthers = false;
  if (side && ai) {
    const [sideAt, aiAt] = [rowReader(side.col), rowReader(ai)];
    const other = side.sides.map((x) => x === 'suspect' || x === 'civilian');
    for (let i = 0, n = d.count ?? side.col.data.length; i < n && !aiOthers; i++) aiOthers = !!other[sideAt(i)] && aiAt(i) > 0;
  }
  const out: PersonStateColumns | null =
    weapon?.holds.some((h) => h) || Object.keys(flags).length || words.length || side
      ? {
          weapon: weapon?.holds.some((h) => h) ? weapon : null,
          flags,
          words,
          side,
          ai,
          aiOthers,
        }
      : null;
  found.set(d, out);
  return out;
}

/** What the recording can say: the holds, states and sides it has words or columns for. */
export function statesOffered(c: PersonStateColumns | null): {
  holds: WeaponHold[];
  states: PersonState[];
  sides: PersonSide[];
} {
  if (!c) return { holds: [], states: [], sides: [] };
  const holds = WEAPON_HOLDS.filter((h) => c.weapon?.holds.includes(h));
  const states = PERSON_STATES.filter((s) => c.flags[s] || c.words.some((w) => w.states.includes(s)));
  const has = new Set(c.side?.sides ?? []);
  const sides = PERSON_SIDES.filter((s) => (s === 'player' || s === 'aiTeam' ? has.has('team') && (s === 'player' || !!c.ai) : has.has(s)));
  return { holds, states, sides };
}

const word = (a: AttributeColumn, row: number) => cell(a, row);

/** A row's hold, states and side; null fields where the recording says nothing. */
export function stateAt(c: PersonStateColumns | null, row: number): { hold: WeaponHold | null; states: PersonState[]; side: PersonSide | null } {
  if (!c || row < 0) return { hold: null, states: [], side: null };
  const hold = c.weapon ? (c.weapon.holds[word(c.weapon.col, row)] ?? null) : null;
  const states: PersonState[] = [];
  for (const s of PERSON_STATES) {
    const f = c.flags[s];
    if ((f && cell(f, row) > 0) || c.words.some((w) => w.states[word(w.col, row)] === s)) states.push(s);
  }
  const team = c.side ? (c.side.sides[word(c.side.col, row)] ?? null) : null;
  const side: PersonSide | null = team === 'team' ? (c.ai && cell(c.ai, row) > 0 ? 'aiTeam' : 'player') : team;
  return { hold, states, side };
}

/** What is left out: the holds, states and sides switched off. */
export interface StatesHidden {
  holds: readonly WeaponHold[];
  states: readonly PersonState[];
  sides: readonly PersonSide[];
}

/** The columns these filters own: set anew by `withStateFilters`, every other filter kept as it is. */
function owned(c: PersonStateColumns): Set<string> {
  const s = new Set<string>();
  if (c.weapon) s.add(c.weapon.col.name);
  for (const a of Object.values(c.flags)) if (a) s.add(a.name);
  for (const w of c.words) s.add(w.col.name);
  if (c.side) s.add(c.side.col.name);
  if (c.ai) s.add(c.ai.name);
  return s;
}

const allowedOf = (n: number, out: (k: number) => boolean) => Array.from({ length: n }, (_, k) => k).filter((k) => !out(k));

/**
 * The store's filters with these switched off: a hold, a state word or a side word is left out of its column's
 * categories; a state flag keeps only rows that are not (0 or not known); AI team mates leave out the rows the game
 * runs, players those it does not, where only team mates are flagged so; with suspects flagged too one filter a column
 * cannot tell them apart, and the two go together, by their side word. Filters on other columns stay as they were.
 */
export function withStateFilters(filters: readonly FilterSpec[], c: PersonStateColumns, hide: StatesHidden): FilterSpec[] {
  const mine = owned(c);
  const out = filters.filter((f) => !('column' in f) || !mine.has(f.column));
  if (c.weapon && hide.holds.length) {
    const col = c.weapon.col;
    out.push({
      kind: 'categories',
      column: col.name,
      allowed: allowedOf(col.categories?.length ?? 0, (k) => hide.holds.includes(c.weapon!.holds[k] as WeaponHold)),
    });
  }
  for (const s of hide.states) {
    const f = c.flags[s];
    if (f)
      out.push({
        kind: 'range',
        column: f.name,
        min: Math.min(f.min, 0),
        max: 0,
      });
  }
  for (const w of c.words) {
    if (!hide.states.some((s) => w.states.includes(s))) continue;
    out.push({
      kind: 'categories',
      column: w.col.name,
      allowed: allowedOf(w.col.categories?.length ?? 0, (k) => hide.states.includes(w.states[k] as PersonState)),
    });
  }
  if (c.side) {
    const sides = c.side.sides;
    const [player, mate] = [hide.sides.includes('player'), hide.sides.includes('aiTeam')];
    const team = c.aiOthers ? player || mate : player && (!c.ai || mate);
    const off = (k: number) => (sides[k] === 'team' ? team : !!sides[k] && hide.sides.includes(sides[k] as PersonSide));
    if (sides.some((_, k) => off(k)))
      out.push({
        kind: 'categories',
        column: c.side.col.name,
        allowed: allowedOf(c.side.col.categories?.length ?? 0, off),
      });
    // One of the two on the team's side: by who runs the row.
    if (c.ai && !team && player !== mate) {
      out.push(
        mate
          ? {
              kind: 'range',
              column: c.ai.name,
              min: Math.min(c.ai.min, 0),
              max: 0,
            }
          : {
              kind: 'range',
              column: c.ai.name,
              min: 1,
              max: Math.max(c.ai.max, 1),
            },
      );
    }
  }
  return out;
}

/** What the store's filters leave out of these, so the switches show what is drawn. */
export function stateFiltersHide(filters: readonly FilterSpec[], c: PersonStateColumns): StatesHidden {
  const cats = (col: AttributeColumn) => {
    const f = filters.find((x) => x.kind === 'categories' && x.column === col.name) as { allowed: number[] } | undefined;
    return f ? new Set(f.allowed) : null;
  };
  const holds: WeaponHold[] = [];
  const wa = c.weapon && cats(c.weapon.col);
  if (c.weapon && wa) for (const h of WEAPON_HOLDS) if (c.weapon.holds.some((x, k) => x === h && !wa.has(k))) holds.push(h);
  const states: PersonState[] = [];
  for (const s of PERSON_STATES) {
    const f = c.flags[s];
    const flagged = f && filters.some((x) => x.kind === 'range' && x.column === f.name && x.max < 1);
    const worded = c.words.some((w) => {
      const a = cats(w.col);
      return a && w.states.some((x, k) => x === s && !a.has(k));
    });
    if (flagged || worded) states.push(s);
  }
  const sides: PersonSide[] = [];
  if (c.side) {
    const a = cats(c.side.col);
    const aiF = c.ai && (filters.find((x) => x.kind === 'range' && x.column === c.ai!.name) as { min: number; max: number } | undefined);
    for (const s of PERSON_SIDES) {
      if (s === 'player' || s === 'aiTeam') {
        const teamOff = !!a && c.side.sides.some((x, k) => x === 'team' && !a.has(k));
        if (teamOff || (aiF && (s === 'aiTeam' ? aiF.max < 1 : aiF.min > 0))) sides.push(s);
      } else if (a && c.side.sides.some((x, k) => x === s && !a.has(k))) sides.push(s);
    }
  }
  return { holds, states, sides };
}

/** A filter these switches made, as what it leaves out, for its chip; null for any other filter. */
export function stateFilterOf(f: FilterSpec, c: PersonStateColumns | null): { kind: 'holds' | 'states' | 'sides'; values: string[] } | null {
  if (!c || !('column' in f) || !owned(c).has(f.column)) return null;
  const h = stateFiltersHide([f], c);
  if (h.holds.length) return { kind: 'holds', values: [...h.holds] };
  if (h.states.length) return { kind: 'states', values: [...h.states] };
  if (h.sides.length) return { kind: 'sides', values: [...h.sides] };
  return null;
}
