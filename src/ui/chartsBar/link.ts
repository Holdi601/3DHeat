/**
 * Charts and the view, both ways. Pointing at a mark lights what it stands
 * for in the view (`state/litStore.ts`) once the pointer has stayed a moment;
 * what is picked in the view - a unit, or a moment of the heat - is one row
 * of the data, and the marks that row is in stay bright in every chart.
 */

import { create } from 'zustand';
import type { ChartData, ChartEntity, MarkFilter } from '../../charts/types';
import type { Engine } from '../../render/engine';
import { useLit } from '../../state/litStore';
import type { Dataset } from '../../state/types';
import { filterOf } from '../signs/markFilter';
import { cell } from '../../data/packed';

/** How long the pointer stays on a mark before the view follows, ms: passing over a chart changes nothing. */
const DWELL = 160;
let timer: ReturnType<typeof setTimeout> | null = null;

/** The mark under the pointer in the chart `from`; null when it left. */
export function pointAt(from: string, e: ChartEntity | null, engine: Engine | null): void {
  if (timer) clearTimeout(timer);
  timer = null;
  const filter = e?.filter ? filterOf(e.filter) : null;
  const now = useLit.getState().lit;
  if (!filter) {
    if (now?.from === from) {
      useLit.setState({ lit: null });
      engine?.invalidate(2);
    }
    return;
  }
  timer = setTimeout(() => {
    useLit.setState({ lit: { filter, label: e!.label, from } });
    engine?.invalidate(2);
  }, DWELL);
}

/** The row picked in the view, of the dataset it is in. */
export const usePicked = create<{ row: number; ds: Dataset | null }>(() => ({ row: -1, ds: null }));

/** Nothing picked and nothing lit any more: the data went, or the view that says it. */
export function letGo(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  useLit.setState({ lit: null });
  usePicked.setState({ row: -1, ds: null });
}

/** Whether a row is in what a mark stands for; null where the mark says nothing of one row (a match, a slice of time). */
export function rowIn(ds: Dataset, row: number, f: MarkFilter): boolean | null {
  if (f.kind === 'team') return ds.teamId ? ds.teamId[row] === f.index : null;
  if (f.kind === 'person') return ds.personId ? ds.personId[row] === f.index : null;
  if (f.kind === 'category' || f.kind === 'range') {
    const a = ds.attrs.find((x) => x.name === f.column);
    if (!a) return null;
    return f.kind === 'category' ? cell(a, row) === f.index : cell(a, row) >= f.lo && cell(a, row) <= f.hi;
  }
  return null;
}

/** The marks the row is in, for `focus`; null where the chart has none of it, so nothing dims. */
export function focusOf(d: ChartData, ds: Dataset | null, row: number): ((s: number, g: number) => boolean) | null {
  if (!ds || row < 0 || row >= ds.count) return null;
  const say = (e: ChartEntity) => (e.filter ? rowIn(ds, row, e.filter) : null);
  const groups = d.groups.map(say);
  const series = d.series.map(say);
  const has = (l: (boolean | null)[]) => l.every((x) => x === null) || l.includes(true);
  if ((!groups.includes(true) && !series.includes(true)) || !has(groups) || !has(series)) return null;
  return (s, g) => groups[g] !== false && series[s] !== false;
}
