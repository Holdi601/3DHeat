/**
 * Tacview ACMI recordings into the viewer: the preview the mapping step shows,
 * with the recording's own reading instructions, and the block a load builds.
 * The file is parsed once (`acmi.ts`) and the table kept for both.
 */

import type { SourceBlock } from './builder';
import { acmiHints, acmiPieces, type AcmiTable } from './acmi';
import { acmiTable } from './acmiTable';
import { withAcmiNearMisses } from './acmiTableNearMisses';
import { progress, type IngestProgress } from './ingest';
import { msg } from './msg';
import { previewTable, tableToBlock, type TablePreview } from './tableIngest';
import type { MappingHints } from './automap';
import type { ColumnMapping } from '../state/types';

/** The table read last, for the load after its preview: the same file comes as another object with every message. */
let last: { key: string; table: Promise<AcmiTable>; drop: ReturnType<typeof setTimeout> } | null = null;
/** How long a preview's table waits for its load: reading it again costs seconds, keeping it 100 bytes a row and more. */
const KEEP_MS = 120_000;
const keyOf = (f: File) => `${f.name}\n${f.size}\n${f.lastModified}`;

/** The recording's table, parsed once for its preview and its load; `done` lets go of it. */
export function acmiTableOf(file: File, done = false): Promise<AcmiTable> {
  const key = keyOf(file);
  const held = last?.key === key ? last.table : null;
  if (last && (done || !held)) {
    clearTimeout(last.drop);
    last = null;
  }
  if (held) return held;
  const table = acmiTable(() => acmiPieces(file), file.name.replace(/\.(zip|txt)?\.?acmi$/i, '')).then(withAcmiNearMisses);
  if (!done) {
    const mine = { key, table, drop: setTimeout(() => last === mine && (last = null), KEEP_MS) };
    (mine.drop as { unref?: () => void }).unref?.();
    last = mine;
    table.catch(() => last === mine && (last = null));
  }
  return table;
}

/** What the mapping step shows of a recording: its columns, the first rows, and how to read it. */
export async function previewAcmi(file: File): Promise<TablePreview> {
  const t = await acmiTableOf(file);
  return previewTable(t, acmiHints(t) as MappingHints);
}

/** A recording as a block, by the mapping the user confirmed (the recording's own, unless changed). */
export async function ingestAcmi(
  file: File,
  mapping: ColumnMapping,
  onProgress: (p: IngestProgress) => void,
  stride = 1,
  /** Where the recording is parsed, when not here: the native app's core (`data/native`). */
  parse?: () => Promise<AcmiTable>,
): Promise<SourceBlock> {
  onProgress(progress(msg('data.ingestParquet.reading', { file: file.name }), 0, 0));
  const t = parse ? withAcmiNearMisses(await parse()) : await acmiTableOf(file, true);
  return tableToBlock(t, file, mapping, onProgress, stride, {
    // The recording's place on the earth, as long as the positions are the
    // projected ones: a load that maps the game's own U and V, or any other
    // column, onto the ground is in no frame a real-world backdrop knows.
    ...(mapping.x === 'X' && mapping.y === 'Y'
      ? { geo: { lat0: t.reference.lat, lon0: t.reference.lon, projection: 'tangent-plane' as const } }
      : {}),
  }, true);
}
