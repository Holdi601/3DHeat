/**
 * Which rows of a tracked thing say where it itself was. The others are what happened to it or by it: a shell's impact
 * stands on its shooter's rows, kilometres away.
 */

import type { Dataset } from '../state/types';
import { rowReader } from './packed';

/**
 * Event labels whose rows are positions of the thing itself. `unit_start`, `unit` and `unit_end` are a unit's own track (a
 * squadron's or a torpedo's, on a track of its own since the load: `data/unitTracks.ts`). `vehicle` is a sample at the
 * vehicle's place - of the one who drives it (Squad) or of the vehicle itself (Arma Reforger) - and `seated` one of
 * somebody in a vehicle: without them a driver stood where they got in, and a Reforger vehicle had no track at all.
 * `camera_position` is the place a player looks at, on the camera's own track (strategy games).
 */
const POSITION_EVENT = /^(position|pos|move|moved|sample|state|tick|update|spawn|spawned|alive|unit|unit_start|unit_end|vehicle|seated|camera_position)?$/i;
/** Event labels whose rows are somewhere else: what was fired, where it struck. */
const ELSEWHERE_EVENT = /^(shot|shots|tracer|impact|impacts|torpedo|explosion|flak|projectile|bullet|shell|weapon_fire|fire|fired)$/i;

/**
 * Which rows are a thing's own positions, by the event column: per event
 * label 1 or 0 (`own`), and the column's id at a row; both null when the data has no
 * event column and every row counts.
 */
export type RowValue = (row: number) => number;

export function positionRows(d: Dataset): { own: Uint8Array | null; ids: RowValue | null } {
  const ev = d.attrs.find((a) => a.kind === 'category' && a.categories && /^events?$/i.test(a.name.trim()));
  if (!ev) return { own: null, ids: null };
  const labels = ev.categories!.map((c) => c.trim());
  const hasPositions = labels.some((l) => /^(position|pos|move|sample|state|tick)$/i.test(l));
  const ok = labels.map((l) => (hasPositions ? POSITION_EVENT.test(l) : !ELSEWHERE_EVENT.test(l)));
  return { own: Uint8Array.from(ok, (v) => (v ? 1 : 0)), ids: rowReader(ev) };
}

/** Seconds a place is repeated before that says the thing stands still (`heldRows`). */
export const HELD_S = 0.3;

/**
 * Rows that only repeat the last known place because no update came in that frame, as the converter says (`sample`:
 * `held`; Ready or Not's tables, a row a frame and an update every few): taken for places, the thing would stand and
 * jump ten times a second. Null where the data says no such thing.
 */
export function heldRows(d: Dataset): ((row: number) => boolean) | null {
  const a = d.attrs.find((x) => x.kind === 'category' && x.categories && /^sample$/i.test(x.name.trim()));
  const code = a ? a.categories!.findIndex((c) => /^held$/i.test(c.trim())) : -1;
  if (code < 0) return null;
  const ids = rowReader(a!);
  return (r) => ids(r) === code;
}
