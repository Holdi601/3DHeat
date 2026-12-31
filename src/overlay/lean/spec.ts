/**
 * Which columns of an overlay's files play which part: the generic loader's
 * own guesses (`autoMap`) with the file's reading instructions laid over them
 * (`heat3d` in the Parquet footer), so a file reads the same here as through
 * the generic loader - axes, flips and scale, look direction, time unit.
 */

import { unitsPerMetreOf } from '../../data/worldUnits';
import { applyHints, autoMap, geoOfHints, parseHints } from '../../data/automap';
import type { ColumnMapping, GeoReference, TimeUnit } from '../../state/types';
import { bodyCentre } from '../../data/actorCentre';
import { rideColumns, type LeanSpec } from './scan';
import { POSTURE_COLUMNS } from '../../figures/personMotion';

const TIME_SCALE: Partial<Record<TimeUnit, number>> = {
  seconds: 1,
  milliseconds: 1e-3,
  microseconds: 1e-6,
  nanoseconds: 1e-9,
  unix_seconds: 1,
  unix_milliseconds: 1e-3,
};

const NAME_COLUMN = /^(name|hero|vehicle|vehicle.?name|unit|unit.?type|model|aircraft|plane|tank|ship|craft|loadout|kit|figure)$/i;
const TYPE_COLUMN = /^(type|class|kind|category|icon|role|domain|vehicle.?type|vehicle.?class)$/i;
const WHO_COLUMN = /^(player|pilot|callsign|side|coalition|country|faction|ai|actor|is.?player|squad|clan|group|user.?id)$/i;
/** Most columns kept per unit. */
const MAX_META = 10;

export interface SpecInput {
  columns: string[];
  /** Up to 50 rows as text, parallel to `columns`. */
  rows: string[][];
  numeric: boolean[];
  /** The `heat3d` footer entry, when the file has one. */
  hints: string | null;
  /** Columns stored as timestamps. */
  timestamps: string[];
}

export type SpecResult =
  | { ok: true; spec: LeanSpec; mapping: ColumnMapping; entitySize?: number; metresPerUnit?: number }
  | { ok: false; reason: 'noPosition' | 'noTime' | 'noUnit' | 'isoTime' };

export function leanSpec(input: SpecInput): SpecResult {
  const hints = parseHints(input.hints);
  let mapping = autoMap({ columns: input.columns, rows: input.rows, numeric: input.numeric, hints });
  if (hints) mapping = applyHints(mapping, hints, input.columns, input.numeric);
  if (!mapping.x) return { ok: false, reason: 'noPosition' };
  if (!mapping.time) return { ok: false, reason: 'noTime' };
  if (!mapping.personId) return { ok: false, reason: 'noUnit' };
  const timestamp = input.timestamps.includes(mapping.time);
  if (mapping.timeUnit === 'iso8601' && !timestamp) return { ok: false, reason: 'isoTime' };
  const timeScale = timestamp ? 1e-3 : (TIME_SCALE[mapping.timeUnit] ?? 1);
  const roles = new Set([mapping.x, mapping.y, mapping.z, mapping.time, mapping.personId, mapping.sessionId, mapping.teamId].filter(Boolean));
  const event = input.columns.find((c) => /^events?$/i.test(c.trim()) && !input.numeric[input.columns.indexOf(c)]) ?? null;
  // A campaign round's sessions (a DCS server's recordings) are kept as which round, so they play as a series (`assemble.ts`).
  const series = input.columns.filter((c) => c === 'campaign' && !input.numeric[input.columns.indexOf(c)]);
  const meta = [...series, ...input.columns.filter((c) => !roles.has(c) && c !== event && !series.includes(c) && (NAME_COLUMN.test(c.trim()) || TYPE_COLUMN.test(c.trim()) || WHO_COLUMN.test(c.trim())))].slice(0, MAX_META);
  const roll = input.columns.find((c) => /^roll$/i.test(c.trim()) && input.numeric[input.columns.indexOf(c)]) ?? null;
  // An alive column (1 alive, 0 a wreck): when a dead unit lives again, so one destruction is one death (`oneDeath.ts`).
  const alive = input.columns.find((c) => /^(alive|is_?alive)$/i.test(c.trim()) && input.numeric[input.columns.indexOf(c)]) ?? null;
  const look = mapping.lookMode === 'vector' && mapping.dirX && mapping.dirY && mapping.dirZ ? 'vector' : mapping.lookMode === 'yawPitch' && mapping.yaw ? 'yawPitch' : 'none';
  // Their stance, lean and jumps, for the figures (`figures/personMotion.ts`); a table that names no kind of unit is people's.
  const posture = input.columns.filter((c) => POSTURE_COLUMNS.includes(c.trim().toLowerCase()));
  // Who sits in what (`data/riders.ts`): only people do.
  const rides = rideColumns(input.columns, event);
  const people = posture.length > 0 || rides !== null || !input.columns.some((c) => NAME_COLUMN.test(c.trim()) || TYPE_COLUMN.test(c.trim()));
  const scale = mapping.axes.scale || 1;
  const entitySize = mapping.entitySize ? mapping.entitySize * scale : undefined;
  const metresPerUnit = mapping.metresPerUnit ? mapping.metresPerUnit / scale : undefined;
  const spec: LeanSpec = {
    time: mapping.time,
    timeScale,
    x: mapping.x,
    y: mapping.y,
    z: mapping.z,
    axes: { up: mapping.axes.up, flipX: mapping.axes.flipX, flipY: mapping.axes.flipY, flipZ: mapping.axes.flipZ, scale, ...(mapping.axes.game ? { game: mapping.axes.game } : {}) },
    track: mapping.personId,
    match: mapping.sessionId,
    event,
    team: mapping.teamId,
    look,
    dirX: mapping.dirX,
    dirY: mapping.dirY,
    dirZ: mapping.dirZ,
    yaw: mapping.yaw,
    pitch: mapping.pitch,
    angleScale: mapping.angleUnit === 'degrees' ? Math.PI / 180 : 1,
    roll,
    meta,
    kinds: meta.filter((c) => !series.includes(c) && (NAME_COLUMN.test(c.trim()) || TYPE_COLUMN.test(c.trim()))),
    alive,
    ...(rides ? { rides } : {}),
    ...(people ? { people, posture } : {}),
    units: unitsPerMetreOf({ entitySize, metresPerUnit }),
    ...lowerOf(new Set(input.columns), input.hints),
  };
  return { ok: true, spec, mapping, entitySize, metresPerUnit };
}

/** How far a file's people are lowered onto their feet: each file says it of its own (`data/actorCentre.ts`). */
function lowerOf(columns: Set<string>, hints: string | null): Pick<LeanSpec, 'lower'> {
  const by = bodyCentre(columns, parseHints(hints));
  return { lower: by ? { by, kind: 'kind' } : undefined };
}

/** The spec for one file with these columns and hints: what it lacks of the optional columns read as absent. */
export function specFor(spec: LeanSpec, columns: Set<string>, hints: string | null = null): LeanSpec | null {
  if (!columns.has(spec.time) || !columns.has(spec.x) || !columns.has(spec.track)) return null;
  // A look column it lacks reads as no attitude there (the keys keep their room for one, level).
  const opt = (c: string | null) => (c && columns.has(c) ? c : null);
  return {
    ...spec,
    y: opt(spec.y),
    z: opt(spec.z),
    match: opt(spec.match),
    event: opt(spec.event),
    team: opt(spec.team),
    pitch: opt(spec.pitch),
    roll: opt(spec.roll),
    alive: opt(spec.alive ?? null),
    ...(spec.posture ? { posture: spec.posture.filter((c) => columns.has(c)) } : {}),
    ...lowerOf(columns, hints),
  };
}

/**
 * Where the load is on the earth: the reference the files' hints give for the
 * columns the load took, when every file gives the same one (as the
 * ACMI converter's files of one theatre do); else none, as the generic loader.
 */
export function sharedGeo(hints: (string | null)[], mapping: { x: string | null; y: string | null; z: string | null }): GeoReference | null {
  let geo: GeoReference | null = null;
  for (const h of hints) {
    const g = geoOfHints(parseHints(h), mapping);
    if (!g) return null;
    if (geo && (g.lat0 !== geo.lat0 || g.lon0 !== geo.lon0 || g.projection !== geo.projection || g.north !== geo.north || g.theatre !== geo.theatre)) return null;
    geo = g;
  }
  return geo;
}
