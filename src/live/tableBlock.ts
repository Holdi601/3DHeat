/**
 * A live table read as a picked file's table is read, without writing and reading it as Parquet in between.
 *
 * `ingestParquet` turns a file's columns into a block: numbers with `toNumber`, text with `displayValue`
 * (missing as ""), the axes remapped, the time scaled, rows without a place dropped, the place on the earth
 * from the footer's hints. This does the same from the table's columns, so a build costs the reading of the
 * rows only (`live.test.ts` holds it to the Parquet path, value for value). A mapping this does not cover (a row
 * filter, objects split by pawn and entity, a time column of text) goes through the Parquet path instead
 * (`fastBlockFits`).
 */

import { geoOfHints, type MappingHints } from '../data/automap';
import type { BlockAttr, SourceBlock } from '../data/builder';
import { Dictionary } from '../data/growable';
import { assertAxes, buildLookFrom, isAbsoluteUnit, remapAxesInPlace, timeFromNumbers } from '../data/ingest';
import { compact } from '../data/ingestParquet';
import { displayValue, toNumber } from '../data/parquet';
import { activeClauses } from '../data/rowFilter';
import type { ColumnMapping } from '../state/types';
import type { LiveTable } from './table';

/** Whether `tableBlock` reads this mapping as the Parquet path would. */
export function fastBlockFits(t: LiveTable, mapping: ColumnMapping): boolean {
  if (activeClauses(mapping.rowFilter).length > 0) return false;
  if (mapping.timeUnit === 'iso8601') return false;
  if (t.column('pawn') && t.column('entity')) return false;
  return true;
}

export function tableBlock(t: LiveTable, mapping: ColumnMapping, hints: MappingHints | null): SourceBlock {
  assertAxes(mapping);
  const n = t.rows;
  const col = (name: string | null) => {
    if (!name) return null;
    const c = t.column(name);
    if (!c) throw new Error(`live table has no column ${name}`);
    return c;
  };
  const numeric = (name: string | null): Float32Array | null => {
    const c = col(name);
    if (!c) return null;
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const v = c.value(i);
      out[i] = v === null ? NaN : toNumber(v);
    }
    return out;
  };
  const numeric64 = (name: string | null): Float64Array | null => {
    const c = col(name);
    if (!c) return null;
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const v = c.value(i);
      out[i] = v === null ? NaN : toNumber(v);
    }
    return out;
  };
  const dict = (name: string | null): { ids: Uint32Array; dict: Dictionary } | null => {
    const c = col(name);
    if (!c) return null;
    const d = new Dictionary();
    const ids = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      const v = c.value(i);
      ids[i] = d.intern(v === null ? '' : displayValue(v));
    }
    return { ids, dict: d };
  };
  const flat = () => new Float32Array(n);
  const rawX = numeric(mapping.x) ?? flat();
  const rawY = numeric(mapping.y) ?? flat();
  const rawZ = numeric(mapping.z) ?? flat();
  const yawRaw = mapping.lookMode === 'yawPitch' ? numeric(mapping.yaw) : null;
  const pitchRaw = mapping.lookMode === 'yawPitch' ? numeric(mapping.pitch) : null;
  const dirX = mapping.lookMode === 'vector' ? numeric(mapping.dirX) : null;
  const dirY = mapping.lookMode === 'vector' ? numeric(mapping.dirY) : null;
  const dirZ = mapping.lookMode === 'vector' ? numeric(mapping.dirZ) : null;
  const timeRaw = numeric64(mapping.time);
  const person = dict(mapping.personId);
  const team = dict(mapping.teamId);
  const session = dict(mapping.sessionId);
  const attrs: BlockAttr[] = [];
  for (const name of mapping.extra) {
    if (!t.column(name)) continue;
    if (mapping.extraNumeric[name] ?? true) attrs.push({ name, kind: 'number', data: numeric(name)! });
    else {
      const r = dict(name)!;
      attrs.push({ name, kind: 'category', data: r.ids, categories: r.dict.labels });
    }
  }
  const { px, py, pz } = remapAxesInPlace({ x: rawX, y: rawY, z: rawZ }, mapping, n);
  const time = timeRaw ? timeFromNumbers(timeRaw, mapping.timeUnit, n) : null;
  const { yaw, pitch } = buildLookFrom(mapping, n, { yawRaw, pitchRaw, dirX, dirY, dirZ });
  let kept = 0;
  const keep = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (Number.isFinite(px[i]) && Number.isFinite(py[i]) && Number.isFinite(pz[i])) {
      keep[i] = 1;
      kept++;
    }
  }
  const block: SourceBlock = {
    rows: n,
    px,
    py,
    pz,
    time,
    timeIsAbsolute: isAbsoluteUnit(mapping.timeUnit),
    yaw,
    pitch,
    personIds: person?.ids ?? null,
    personLabels: person?.dict.labels ?? [],
    teamIds: team?.ids ?? null,
    teamLabels: team?.dict.labels ?? [],
    sessionIds: session?.ids ?? null,
    sessionLabels: session?.dict.labels ?? [],
    attrs,
    rejected: n - kept,
  };
  const geo = geoOfHints(hints, mapping);
  if (geo) block.geo = geo;
  const timeLabel = hints?.columns?.timeLabel;
  if (typeof timeLabel === 'string' && timeLabel.trim() && mapping.time && mapping.time === hints?.columns?.time && !isAbsoluteUnit(mapping.timeUnit))
    block.timeLabel = timeLabel.trim().slice(0, 60);
  return kept === n ? block : compact(block, keep, kept);
}
