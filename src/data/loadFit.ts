import type { ColumnMapping } from '../state/types';
import type { HostMemory } from './hostMemory';
import { checkFit, corePageRows, estimateFootprint, type Budgets, type CoreFit } from './memory';

/**
 * The page's copy of a load the core builds (`buildsInCore`: Parquet it reads,
 * or any other format whose blocks it merges, FB12-D1), for `rows` rows in
 * `tables` tables; null for a load the page builds. With it `checkFit` judges
 * the rows against the machine (`ramCore`), without it against the tab.
 */
export function coreFitOf(
  coreBuilt: boolean,
  mapping: ColumnMapping | null,
  budgets: Budgets,
  host?: HostMemory | null,
): (rows: number, tables: number) => CoreFit | null {
  return (rows, tables) => (coreBuilt && mapping ? { pageRows: corePageRows(mapping, rows, tables, budgets.ram, host) } : null);
}

/**
 * Whether matches of `rows` rows in `tables` tables fit, for the load card's
 * whole-matches advice: the same check and budget as the stride's, a pre-filter
 * keeping `keepShare` of the rows and `labelsPerRow` labels a kept row.
 */
export function wholeFitsOf(
  mapping: ColumnMapping | null,
  budgets: Budgets,
  coreFit: (rows: number, tables: number) => CoreFit | null,
  keepShare = 1,
  labelsPerRow = 0,
  columns: number | null = null,
): (rows: number, tables: number) => boolean {
  return (rows, tables) => {
    if (!mapping || rows <= 0) return rows <= 0;
    const r = Math.floor(rows * keepShare);
    const fp = estimateFootprint(mapping, r, tables, labelsPerRow * r, columns);
    return checkFit(fp, budgets, coreFit(r, tables)).verdict !== 'too-big';
  };
}
