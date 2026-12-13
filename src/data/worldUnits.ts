/**
 * How many of a table's world units make a metre: what sizes the figures (models are in metres), and turns distances
 * and speeds into metres and back. A file's hints say it as `entity.metresPerUnit` (a World of Warships unit is 15 m
 * by hull geometry), else by how big one tracked person is (`entity.size`, a CS2 player 32 units for 0.8 m); 1 without
 * either (metres).
 */
export function unitsPerMetreOf(d: { entitySize?: number; metresPerUnit?: number }): number {
  if (d.metresPerUnit && d.metresPerUnit > 0) return 1 / d.metresPerUnit;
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
  return undefined;
}

/** A World of Warships world unit in metres, placed against hull geometry (heat3d-wows-replay's module notes). */
export const WOWS_METRES_PER_UNIT = 15;
