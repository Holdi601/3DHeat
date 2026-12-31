/** The app behind the search over many recordings (`run.ts`): its loads, its core and its shelf. */

import { autoMap } from '../../data/automap';
import { tablesOf, loader } from '../../data/loader';
import { call, coreEndpoint } from '../../data/native/core';
import { useStore } from '../../state/store';
import type { ColumnMapping } from '../../state/types';
import { BagReader } from '../core/bag';
import { bagOf, coreSearch } from '../core/transport';
import type { ManyHost } from './run';

/** Rows the page takes of a recording: it reads only where people started from them, and lets them go at once. */
const PAGE_ROWS = 200_000;

/** `files`: those of recording `i`, fetched when its turn comes, the first one naming it. */
export async function nativeHost(files: (i: number) => Promise<File[]>): Promise<ManyHost> {
  const core = await coreEndpoint();
  /** The columns kept, by the tables' columns: those of the first such file, as a load of them all has them. */
  const kept = new Map<string, Pick<ColumnMapping, 'extra' | 'extraNumeric'>>();
  /** Whether a column is numbers, as the first file that has it says: a file of nothing but empty rows says otherwise. */
  const numeric = new Map<string, boolean>();
  return {
    async read(i) {
      const picked = await files(i);
      if (!picked.length) return null;
      const tables = await tablesOf(picked);
      const p = await loader.preview(tables[0]);
      const own = autoMap({ columns: p.columns, rows: p.rows, numeric: p.numeric, logicalTypes: p.logicalTypes, hints: p.hints, constant: p.constant, fileCount: 2 });
      const key = JSON.stringify(p.columns);
      const { extra, extraNumeric } = kept.get(key) ?? own;
      kept.set(key, { extra, extraNumeric });
      for (const c of extra) if (!numeric.has(c)) numeric.set(c, extraNumeric[c] ?? true);
      const mapping: ColumnMapping = { ...own, extra, extraNumeric: Object.fromEntries(extra.map((c) => [c, numeric.get(c)!])), onDemand: [], delimiter: p.delimiter };
      const { rows } = await loader.measure(tables);
      const { cpu: threads, ram } = useStore.getState().budgets;
      const ds = await loader.ingest(tables, mapping, p.columns, picked[0].name, 1, rows, undefined, { threads, ram, pageRows: PAGE_ROWS });
      return { ds, name: picked[0].name };
    },
    drop: (ds) => loader.discard?.(ds),
    async shelve(ds, on, columns) {
      const r = await call(core, { case: 'search', value: { token: 'shelf', handle: BigInt(ds.native!.handle), step: 'shelve', json: JSON.stringify({ on, columns }) } }, 'searchAnswer');
      return { handle: new BagReader(bagOf(r)).num('handle') };
    },
    search: (handle, onWaiting) => coreSearch(core, handle, onWaiting),
    close: (handle) => void call(core, { case: 'closeDataset', value: { handle: BigInt(handle) } }, 'closed').catch(() => undefined),
  };
}
