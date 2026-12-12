import { parseHints } from '../data/automap';
import { ingestFiles } from '../data/ingestFiles';
import type { ColumnMapping, Dataset } from '../state/types';
import type { LiveTable } from './table';
import { fastBlockFits, tableBlock } from './tableBlock';

/**
 * The table's dataset: read straight from its columns where `tableBlock` covers the mapping, else written as
 * Parquet and read back. Either way through `ingestFiles`, as a picked file.
 */
export async function buildDataset(t: LiveTable, sessionHints: Record<string, unknown>, mapping: ColumnMapping, columns: string[], name: string): Promise<{ dataset: Dataset; fast: boolean }> {
  // Every kept column read now: the table is not a file to read the others from later.
  const m: ColumnMapping = { ...mapping, extra: [...mapping.extra, ...(mapping.onDemand ?? [])], onDemand: [] };
  const fast = fastBlockFits(t, m);
  const file = fast ? new File([], 'live.parquet') : new File([t.parquet(sessionHints)], 'live.parquet');
  const hints = fast ? parseHints(JSON.stringify(t.hints(sessionHints))) : null;
  const { dataset } = await ingestFiles({
    files: [file],
    mapping: m,
    columns,
    name,
    expectedRows: t.rows,
    ...(fast ? { parseFile: async () => tableBlock(t, m, hints) } : {}),
  });
  delete dataset.columnSource;
  return { dataset, fast };
}

