/**
 * Where a dataset on screen comes from, said by whoever puts one there: the data panel's files, a live match, a table
 * made of the laps, rows of a heat map from tiles, or made up here. A session asks it before anything taken out of the
 * dataset goes to the others (`session/goesOut.ts`): one nobody said it of goes to nobody.
 */

import { rootOf } from './lineage';
import type { Dataset } from './types';

export type DataOrigin =
  /** Files the data panel loaded: `of` is its record of that very load (`session/dataRefs.ts`). */
  | { kind: 'files'; of: object }
  /** A live match; `fromHost`: the session's host's, `turn`: of which session (`session/shareTurn.ts`). */
  | { kind: 'live'; sid: string; fromHost: boolean; turn: number }
  /** A table made of the laps loaded then (`session/lapShare.ts`, `lapsTag`). */
  | { kind: 'laps'; tag: string }
  /** Rows out of the files a heat map from tiles is made of. */
  | { kind: 'tiles'; files: readonly File[] }
  /** Made up here: of no recording. */
  | { kind: 'made' };

const origins = new WeakMap<Dataset, DataOrigin>();

export function noteOrigin(d: Dataset, o: DataOrigin): void {
  origins.set(rootOf(d), o);
}

/** Of `d`, or of the dataset it was made from; null where nobody said. */
export function originOf(d: Dataset | null | undefined): DataOrigin | null {
  return d ? (origins.get(d) ?? origins.get(rootOf(d)) ?? null) : null;
}
