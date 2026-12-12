/**
 * Loading for a purpose (docs/loading-files.md#what-do-you-want-to-see): the
 * user says what they want to see - kills and deaths, where everyone goes,
 * hits on vehicles - and the load reads only what that view needs. A row or a
 * column the purpose does not need stays in the files, so the same memory
 * holds many more matches.
 *
 * Pure: which purposes a pick offers (from its game and its columns), and the
 * column mapping a purpose turns the guessed one into (its pre-filter, the
 * columns kept, the columns left to read later). The Source panel applies it;
 * the hit purposes hand the files to their own analyses instead.
 */

import type { ColumnMapping } from '../state/types';
import type { RowFilterClause } from './rowFilter';
import { onDemandEligible } from './columnSource';

export type PurposeId = 'everything' | 'moves' | 'kills' | 'vehicleHits' | 'personHits';

/** In the order the card lists them: the cheap, common ones first, everything last. */
export const PURPOSES: readonly PurposeId[] = ['kills', 'moves', 'vehicleHits', 'personHits', 'everything'];

/** The purposes that are not a row load: their files go to an analysis of their own. */
export const HIT_PURPOSES: readonly PurposeId[] = ['vehicleHits', 'personHits'];

export function isHitPurpose(p: PurposeId): boolean {
  return HIT_PURPOSES.includes(p);
}

/** Games whose files the vehicle-hit analysis reads (`vehicle/mass/scan.ts`). */
const VEHICLE_HIT_GAMES = new Set(['warthunder', 'war-thunder', 'dcs', 'tacview', 'il2']);
/** Games whose files the person-hit analysis reads (`person/scan.ts`). */
const PERSON_HIT_GAMES = new Set(['cs2', 'valorant', 'arma3', 'arma', 'r6', 'squad']);

/** A column that holds what happened in a row. */
export const EVENT_COLUMN = /^(event|events|event.?type|type|kind|action)$/i;
/** Event values that are a kill or a death, in any game's words. */
export const KILL_LIKE = /kill|death|died|dead|destroy|frag/i;
/** Kill and death values the files may hold past the profile's sample (it reads the first rows only). */
const KILL_EVENTS = ['kill', 'kills', 'killed', 'death', 'deaths', 'dead', 'died', 'destroyed', 'player_death', 'unit_killed', 'frag'];
/** Event values that are a position sample, in any game's words. */
const MOVE_LIKE = /^(position|positions|pos|move|moved|movement|sample|state|track|tick|frame|snapshot|update)$/i;
const MOVE_EVENTS = ['position', 'pos', 'move', 'sample', 'state', 'tick', 'snapshot'];

/** Extra columns each row purpose keeps loaded: who did it to whom, with what, and on which side. */
const KEEP: Partial<Record<PurposeId, RegExp>> = {
  kills: /weapon|ammo|other|victim|attacker|killer|vehicle|class|unit.?type|team|side|won|win|map|mode|round|headshot|assist|life/i,
  moves: /vehicle|class|unit.?type|team|side|won|win|map|mode|round|alive|health/i,
};

export interface PurposeInput {
  /** The game the files name (`PickIdentity.gameId`); null when they do not. */
  gameId: string | null;
  /** The table's columns, once read; null before. */
  columns: readonly string[] | null;
  /** The file names picked (an IL-2 mission report, an OCAP recording). */
  names: readonly string[];
}

export interface PurposeOffer {
  id: PurposeId;
  /** False: these files cannot give it (the card does not list it). */
  offered: boolean;
}

/** The pick's event column, or null. */
export function eventColumnOf(columns: readonly string[] | null): string | null {
  return columns?.find((c) => EVENT_COLUMN.test(c.replace(/[\s-]/g, '_'))) ?? null;
}

export function offersVehicleHits(p: PurposeInput): boolean {
  if (p.gameId && VEHICLE_HIT_GAMES.has(p.gameId.toLowerCase())) return true;
  if (p.names.some((n) => /^missionReport.*\.txt$/i.test(n) || /\.acmi$/i.test(n))) return true;
  const cols = new Set(p.columns ?? []);
  return cols.has('hitLocalX') || (cols.has('otherVehicle') && cols.has('event'));
}

export function offersPersonHits(p: PurposeInput): boolean {
  if (p.gameId && PERSON_HIT_GAMES.has(p.gameId.toLowerCase())) return true;
  return p.names.some((n) => /\.(json|json\.gz)$/i.test(n)) && !p.columns;
}

/** What the pick offers, every purpose listed (those it cannot give marked so). */
export function purposeOffers(p: PurposeInput): PurposeOffer[] {
  return PURPOSES.map((id): PurposeOffer => {
    switch (id) {
      case 'kills':
        // Before the columns are read the offer stands; once they are, it needs an event column.
        return { id, offered: !p.columns || !!eventColumnOf(p.columns) };
      case 'vehicleHits':
        return { id, offered: offersVehicleHits(p) };
      case 'personHits':
        return { id, offered: offersPersonHits(p) };
      default:
        return { id, offered: true };
    }
  });
}

/** The values of the event column a purpose keeps: those of the file's sample that match, and the usual names. */
export function purposeEvents(id: 'kills' | 'moves', sampled: readonly string[]): string[] {
  const like = id === 'kills' ? (v: string) => KILL_LIKE.test(v) : (v: string) => MOVE_LIKE.test(v);
  const known = id === 'kills' ? KILL_EVENTS : MOVE_EVENTS;
  const out: string[] = [];
  for (const v of [...sampled.filter(like), ...known]) if (!out.includes(v)) out.push(v);
  return out;
}

/**
 * The mapping for a row purpose, from `base` (the guessed mapping, as Everything loads it):
 * - `everything`: `base` as it is;
 * - `kills`: only the kill and death rows, the columns that say who, with what, on which side;
 * - `moves`: only the position rows (where the table marks them), the columns that say what and whose.
 * Columns the purpose does not keep wait in the files (read when a view asks) where the format
 * reads a column alone (`parquet`), else they are left out. Null: the purpose cannot be loaded
 * as rows (a hit purpose, or kills without an event column).
 */
export function purposeMapping(
  id: PurposeId,
  base: ColumnMapping,
  columns: readonly string[],
  sampledEvents: readonly string[],
  parquet: boolean,
): ColumnMapping | null {
  if (id === 'everything') return base;
  if (id !== 'kills' && id !== 'moves') return null;
  const event = eventColumnOf(columns);
  if (id === 'kills' && !event) return null;
  const keep = KEEP[id]!;
  const filter: RowFilterClause[] = [];
  if (event) {
    const values = purposeEvents(id, sampledEvents);
    // Moves: only where the table marks its position rows; a table of samples alone keeps every row.
    if (id === 'kills' || sampledEvents.some((v) => MOVE_LIKE.test(v))) filter.push({ column: event, kind: 'set', values });
  }
  const candidates = [...base.extra, ...(base.onDemand ?? [])];
  const extra = candidates.filter((c, i) => candidates.indexOf(c) === i && (c === event || keep.test(c) || !onDemandEligible(c)));
  const rest = candidates.filter((c, i) => candidates.indexOf(c) === i && !extra.includes(c));
  return {
    ...base,
    extra,
    onDemand: parquet ? rest.filter((c) => onDemandEligible(c)) : [],
    extraNumeric: Object.fromEntries(Object.entries(base.extraNumeric).filter(([k]) => extra.includes(k) || rest.includes(k))),
    rowFilter: filter,
  };
}
