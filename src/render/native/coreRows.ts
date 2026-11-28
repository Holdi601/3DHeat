/**
 * What the native app's core is asked to build the heat modes' per-row data with
 * (`viewport_core_rows`, `native/crates/core/src/rowmodes.rs`): on a core-built load
 * the page keeps every k-th row of, line heat's routes and the wedges' bearings are
 * made by the core over every row and handed to the viewport inside the app, the
 * same values the page's `buildLines` and `computeDirections` give on a load that
 * holds every row. The page resolves its settings to what the core reads: column
 * names and, per category id (the core's and the page's are one), a membership or
 * a source.
 */
import { lookup, routeColumn, type LineSettings } from '../../data/lines';
import type { Dataset } from '../../state/types';
import { aimAttrs, DIR_SOURCES, kindSources, otherColumn, type DirSource } from '../direction';

export interface CoreLinesRequest {
  persons: number;
  /** The events column, or null for whole tracks. */
  column: string | null;
  /** Per category id: 1 where the value begins / ends / lies along a route; null: none chosen. */
  starts: number[] | null;
  ends: number[] | null;
  points: number[] | null;
  maxJump: number | null;
}

export interface CoreDirsRequest {
  persons: number;
  /** `DIR_SOURCES` index. */
  source: number;
  /** The event column and per category id its own source (255: `source`), where `by` names any. */
  events: string | null;
  kinds: number[];
  /** The aim vector's columns: x, y (and z). */
  aim: string[] | null;
  axes: Dataset['axes'] | null;
  /** The other party's column and per category id the person it names (-1: none). */
  other: string | null;
  otherPerson: number[];
}

const list = (a: ArrayLike<number> | null): number[] | null => (a ? Array.from(a) : null);

export function coreLinesRequest(ds: Dataset, s: LineSettings): CoreLinesRequest {
  const col = routeColumn(ds, s);
  return {
    persons: ds.personLabels.length,
    column: col ? col.name : null,
    starts: list(lookup(col, s.starts)),
    ends: list(lookup(col, s.ends)),
    points: list(lookup(col, s.points)),
    maxJump: s.maxJump ? s.maxJump : null,
  };
}

export function coreDirsRequest(ds: Dataset, source: DirSource, by: Record<string, DirSource> | undefined): CoreDirsRequest {
  const ks = kindSources(ds, by);
  const aim = aimAttrs(ds);
  const other = otherColumn(ds);
  return {
    persons: ds.personLabels.length,
    source: DIR_SOURCES.indexOf(source),
    events: ks ? ks.column.name : null,
    kinds: ks ? Array.from(ks.sources) : [],
    aim: aim ? [aim.x.name, aim.y.name, ...(aim.z ? [aim.z.name] : [])] : null,
    axes: ds.axes ?? null,
    other: other ? other.name : null,
    otherPerson: other ? Array.from(other.person) : [],
  };
}
