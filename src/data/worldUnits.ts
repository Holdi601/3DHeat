/**
 * How many of a table's world units make a metre: what sizes the figures (models are in metres), and turns distances
 * and speeds into metres and back. A file's hints say it as `entity.metresPerUnit` (a World of Warships unit is 15 m
 * by hull geometry), else by how big one tracked person is (`entity.size`, a CS2 player 32 units for 0.8 m); 1 without
 * either (metres).
 */
export function unitsPerMetreOf(d: { entitySize?: number; metresPerUnit?: number }): number {
  if (d.metresPerUnit && d.metresPerUnit > 0) return 1 / d.metresPerUnit;
  // Said in metres already: how wide a person is told (0.6 for Rainbow Six, 0.8 elsewhere) is no other unit. Its people,
  // reinforced walls and barricades came out at three quarters of their size, hung over the floor's edge.
  if (d.entitySize && d.entitySize >= 0.4 && d.entitySize <= 1.6) return 1;
  return d.entitySize ? d.entitySize / 0.8 : 1;
}

/**
 * Metres a world unit is, by a converter's hints: `entity.metresPerUnit` where given. World of Warships tables from
 * converters before it was there said `entity.size` 12 for a ship (180 m), read as a person's size: their ships came
 * out 225x too big (15 units a metre). Their unit is 15 m (the converter's own note: by hull geometry), as said here.
 */
export function metresPerUnitOfHints(h: { kind?: unknown; entity?: { size?: number; metresPerUnit?: number } }): number | undefined {
  const m = h.entity?.metresPerUnit;
  if (typeof m === 'number' && Number.isFinite(m) && m > 0) return m;
  if (h.kind === 'wows-replay') return WOWS_METRES_PER_UNIT;
  // World of Tanks says 7, a tank's length in metres: read as a person's size its tanks came out 60 m long.
  if (h.kind === 'wot-replay') return 1;
  return undefined;
}

/** A World of Warships world unit in metres, placed against hull geometry (heat3d-wows-replay's module notes). */
export const WOWS_METRES_PER_UNIT = 15;

/**
 * A World of Warships world unit in the game's own metres: the distances the game shows and plays by (firing,
 * torpedo and detection ranges, the km on its map) are twice its models' scale. Measured on the user's replays
 * (2026-12-21): torpedoes run out after their range / 30 units (7,999.8 m: 266.7 units), the farthest main-battery
 * shots land at the firing range / 30 (spotter aircraft: x1.2), while a hit's height on the hull in metres is 15
 * times its height in units (`WOWS_METRES_PER_UNIT`, the figures' scale).
 */
export const WOWS_GAME_METRES_PER_UNIT = 30;

/**
 * How much faster a World of Warships ship covers the game's own metres than the knots the game shows it at: a battle's
 * sailing is sped up. Measured on 70 matches (2026-12-31): every torpedo's speed comes out as the whole knots the game
 * lists at 5.22 (289 speeds), and 1,504 ships' full speeds as their own (or 5 % above, the speed flag).
 */
export const WOWS_SPEED_UP = 5.22;

type UnitsOf = { entitySize?: number; metresPerUnit?: number; axes?: { game?: string } | null; attrs?: readonly { name: string }[] };

/**
 * Whether a table is a World of Warships or a World of Tanks replay's: both converters write `battleTime`. A World of
 * Tanks unit is a metre (`metresPerUnitOfHints`), never a World of Warships one: read as the other its tanks drove at a
 * third of their speed.
 */
export function wargamingGameOf(d: UnitsOf): 'wows' | 'wot' | null {
  if (!d.attrs?.some((a) => a.name === 'battleTime')) return null;
  return d.metresPerUnit === 1 || /tanks|^wot$/i.test(d.axes?.game ?? '') ? 'wot' : 'wows';
}
const isWowsTable = (d: UnitsOf): boolean => wargamingGameOf(d) === 'wows';

/** A Source engine unit (CS2, Deadlock: the converters' `entity.size` 32, a player's hull) is an inch. */
export const SOURCE_UNITS_PER_METRE = 1 / 0.0254;

/**
 * Data units a metre of the game's distances (weapon and detection ranges): the figures' `unitsPerMetreOf`, but
 * for World of Warships the game's own metres (`WOWS_GAME_METRES_PER_UNIT`), at the table's scale; and for the
 * Source engine's tables the exact inch (a weapon's 8,192 units are 208.1 m: at the figures' rounded 40 units a
 * metre its range came out 1.6 % too far).
 */
export function gameUnitsPerMetreOf(d: UnitsOf): number {
  const k = unitsPerMetreOf(d);
  if (isWowsTable(d) && d.metresPerUnit) return (k * WOWS_METRES_PER_UNIT) / WOWS_GAME_METRES_PER_UNIT;
  if (!d.metresPerUnit && d.entitySize === 32) return SOURCE_UNITS_PER_METRE;
  return k;
}

/** Metres a world unit is, as a ruler on the map says them (the game's own distances); 1 without data. */
export function rulerMetresPerUnit(d: Parameters<typeof gameUnitsPerMetreOf>[0] | null | undefined): number {
  return d ? 1 / gameUnitsPerMetreOf(d) : 1;
}

/**
 * What speeds and distances worked out from the figures' metres (`unitsPerMetreOf`) are multiplied by to read as the
 * game shows them; null where they already do.
 */
export function gameScaleOf(d: UnitsOf): { speed: number; length: number } | null {
  if (!isWowsTable(d) || !d.metresPerUnit) return null;
  const length = WOWS_GAME_METRES_PER_UNIT / WOWS_METRES_PER_UNIT;
  return { speed: length / WOWS_SPEED_UP, length };
}
