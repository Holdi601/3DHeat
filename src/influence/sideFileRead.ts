/**
 * Reading a match's influence side file (`<match>.influences.parquet`, role `influences` in its `.3dheat`): apart from
 * the worker that runs it, so the tests can read one too. A few hundred rows a match.
 */

import { parquetMetadataAsync, parquetReadObjects, type Compressors } from 'hyparquet';
import { decompress as zstd } from 'fzstd';
import { asyncBufferFromFile } from '../data/parquet';
import { INFLUENCE_COLUMNS } from './rows';

/** The side file's name beside the table. */
export const INFLUENCE_SIDE = /\.influences\.(parquet|pq)$/i;
/** The container member's role. */
export const INFLUENCE_ROLE = 'influences';
/** The parquet key the converters write the row format's version under. */
export const FORMAT_KEY = 'heat3d.influences.version';
/** Row format versions this viewer reads (influence-rows draft 4). */
export const FORMATS = new Set(['4']);

export function isInfluenceSideFile(name: string): boolean {
  return INFLUENCE_SIDE.test(name);
}

export interface SideRead {
  /** `ok` read; `missing` the match has no side file (not recorded); `newer` a format this viewer does not know; `unreadable` it could not be read. */
  status: 'ok' | 'missing' | 'newer' | 'unreadable';
  version: string;
  rows: Record<string, unknown>[];
}

const COMPRESSORS: Compressors = {
  ZSTD: (input, outputLength) => zstd(input, new Uint8Array(outputLength)),
};

/** The side file's rows: `time`, the key columns asked for that it has, and the influence columns. */
export async function readInfluenceSide(file: File, keys: readonly string[]): Promise<SideRead> {
  const buf = asyncBufferFromFile(file);
  const metadata = await parquetMetadataAsync(buf);
  const version = String(metadata.key_value_metadata?.find((kv) => kv.key === FORMAT_KEY)?.value ?? '');
  if (version && !FORMATS.has(version)) return { status: 'newer', version, rows: [] };
  const names = new Set(metadata.schema.map((s) => s.name));
  const columns = ['time', ...keys, ...INFLUENCE_COLUMNS].filter((c, i, all) => names.has(c) && all.indexOf(c) === i);
  if (!names.has('inflId')) return { status: 'ok', version, rows: [] };
  const rows = (await parquetReadObjects({ file: buf, metadata, columns, compressors: COMPRESSORS })) as Record<string, unknown>[];
  return { status: 'ok', version, rows };
}
