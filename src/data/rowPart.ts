/**
 * Some rows of a dataset as one of their own: what the map heat draws when it draws a few of a load's rows at places
 * of their own (the near misses, `nearmiss/place.ts`). The renderers take it as any load the page built, so a load the
 * app's core holds is drawn from it just the same, and only these rows go to the graphics card.
 *
 * Its columns are read from the source on first use. A row of it stands for a row of the source (`sourceRow`), which
 * is what everything outside the heat knows: tracks, cards, analyses.
 */

import type { AttributeColumn, Dataset } from '../state/types';
import { rowReader } from './packed';

interface Part {
  from: Dataset;
  rows: Uint32Array;
}

const parts = new WeakMap<Dataset, Part>();

/** The dataset these rows are of, and which of its rows; null for a dataset that is whole. */
export function partOf(d: Dataset | null): Part | null {
  return (d && parts.get(d)) ?? null;
}

/** The source's row that row `row` of `d` stands for: itself where `d` is whole. */
export function sourceRow(d: Dataset | null, row: number): number {
  const p = partOf(d);
  return p && row >= 0 ? p.rows[row] : row;
}

type Values = Float32Array | Uint32Array | Uint16Array | Uint8Array;

/** The values of `rows` of a column held whole. */
export function gather<T extends Values>(data: T, rows: Uint32Array): T {
  const out = new (data.constructor as new (n: number) => T)(rows.length);
  for (let i = 0; i < rows.length; i++) out[i] = data[rows[i]];
  return out;
}

function gatherColumn(a: AttributeColumn, rows: Uint32Array): AttributeColumn {
  let made: AttributeColumn['data'] | null = null;
  const { data: _, ...rest } = Object.getOwnPropertyDescriptors(a);
  const out = Object.defineProperties({}, rest) as AttributeColumn;
  Object.defineProperty(out, 'data', {
    enumerable: true,
    get() {
      if (made) return made;
      // Row by row, so a column kept packed (`data/packed.ts`) is not made whole for a few of its rows.
      const read = rowReader(a);
      const v = a.kind === 'number' ? new Float32Array(rows.length) : new Uint32Array(rows.length);
      for (let i = 0; i < rows.length; i++) v[i] = read(rows[i]);
      return (made = v);
    },
  });
  return out;
}

/** What a part brings of its own: its rows' places, and columns the source has not. */
export interface PartOwn {
  px: Float32Array;
  py: Float32Array;
  pz: Float32Array;
  attrs: AttributeColumn[];
}

/**
 * `rows` (rising) of `d` as a dataset, at the places given. Who, when and which match are theirs, the labels, the
 * extent and the session tables the source's; nothing the core holds for the source is.
 */
export function rowPart(d: Dataset, rows: Uint32Array, own: PartOwn): Dataset {
  const take = <T extends Values>(v: T | null | undefined): T | null => (v ? gather(v, rows) : null);
  const out: Dataset = {
    ...d,
    id: `${d.id}/${++made}`,
    count: rows.length,
    px: own.px,
    py: own.py,
    pz: own.pz,
    time: take(d.time),
    lifetime: take(d.lifetime),
    yaw: take(d.yaw),
    pitch: take(d.pitch),
    personId: take(d.personId),
    teamId: take(d.teamId),
    sessionId: take(d.sessionId),
    attrs: [...d.attrs.map((a) => gatherColumn(a, rows)), ...own.attrs],
  };
  delete out.native;
  delete out.pyTrue;
  delete out.fromRow;
  parts.set(out, { from: d, rows });
  return out;
}

let made = 0;

/**
 * How many rows of the load each row of the page stands for: 1 where the page has them all, and for a row the core
 * always hands over (`NativeDatasetInfo.whole`); else every so many-th is here (`pageStep`).
 */
export function rowShare(d: Dataset): ((row: number) => number) | null {
  const p = partOf(d);
  const src = p ? p.from : d;
  const step = src.native?.pageStep ?? 1;
  if (step <= 1) return null;
  const whole = src.native!.whole;
  const of = (row: number) => (whole?.[row] ? 1 : step);
  return p ? (row) => of(p.rows[row]) : of;
}
