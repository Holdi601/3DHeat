import { useEffect, useMemo, useState } from 'react';
import { COST_SOURCE, currencyUnit, isMoney, shownValue, valueColumnsOf, type ValueColumn } from '../../data/cost';
import { int, num, t } from '../../i18n';
import { useStore } from '../../state/store';
import type { Dataset } from '../../state/types';
import { Section, Segmented, Select } from '../controls';
import { SortControl } from '../sort/SortControl';
import { useSort, useSorted } from '../sort/useSort';
import { inFrames } from '../../data/slices';

/** A value column said in words: what it counts and in what. */
export function valueColumnLabel(c: ValueColumn, money: 'usd' | 'eur' = 'usd'): string {
  const kind = c.flow === 'net' ? t('value.kind.net') : c.flow === 'earn' ? t('value.kind.earn') : t(`value.kind.${c.kind ?? 'total'}`);
  return t('value.column', { kind, unit: currencyUnit(c.currency, money) });
}

/** Rows summed in one step: about 1.5 ms (2^18 took 6 ms a step in the app, FB12-D1). */
export const SUM_SLICE = 1 << 16;

/**
 * Each value column's sum over the dataset, and the share of priced rows that were estimated:
 * once per dataset, a slice of rows at a time between frames. Summed in one go on the load's
 * last frame it held the page up 150 ms on 6.8 million rows. Totals are NaN until summed.
 */
function useTotals(ds: Dataset | null): { totals: { col: ValueColumn; total: number }[]; estimated: number | null } {
  const cols = useMemo(() => (ds ? valueColumnsOf(ds.attrs) : []), [ds]);
  const [done, setDone] = useState(NOTHING);
  useEffect(() => {
    if (!ds) return setDone(NOTHING);
    let stop = false;
    const arrays = cols.map((c) => ds.attrs.find((x) => x.name === c.name)!.data as ArrayLike<number>);
    const src = ds.attrs.find((a) => a.name === COST_SOURCE)?.data ?? null;
    const sums = cols.map(() => 0);
    // A slice of rows a step, run between the viewer's frames in what their budget leaves (`inFrames`).
    function* sum(): Generator<void, void, void> {
      let priced = 0;
      let rough = 0;
      for (let k = 0; k < arrays.length; k++) {
        const a = arrays[k];
        for (let i = 0; i < a.length; ) {
          const end = Math.min(a.length, i + SUM_SLICE);
          let s = sums[k];
          for (; i < end; i++) if (a[i] === a[i]) s += a[i];
          sums[k] = s;
          if (stop) return;
          yield;
        }
      }
      if (src)
        for (let i = 0; i < src.length; ) {
          const end = Math.min(src.length, i + SUM_SLICE);
          for (; i < end; i++) {
            const v = src[i];
            if (v > 0) {
              priced++;
              if (v > 1) rough++;
            }
          }
          if (stop) return;
          yield;
        }
      if (!stop) setDone({ ds: ds!, sums, estimated: priced ? rough / priced : null });
    }
    void inFrames(sum());
    return () => {
      stop = true;
    };
  }, [ds, cols]);
  const ready = done.ds === ds;
  const totals = useMemo(() => cols.map((col, k) => ({ col, total: ready ? done.sums[k] : NaN })), [cols, ready, done]);
  return { totals, estimated: ready ? done.estimated : null };
}

/** Weigh the heat by what rows cost or earned (`data/cost.ts`), with the totals. */
export function ValueSection() {
  const dataset = useStore((s) => s.dataset);
  const heat = useStore((s) => s.heat);
  const patchHeat = useStore((s) => s.patchHeat);
  const money = heat.money ?? 'usd';
  const { totals, estimated } = useTotals(dataset);
  const options = useMemo(() => totals.map((x) => ({ value: x.col.name, label: valueColumnLabel(x.col, money) })), [totals, money]);
  const sort = useSort<{ col: ValueColumn; total: number }>(
    'value.totals',
    [
      { id: 'name', label: t('ui.sort.name'), key: (x) => valueColumnLabel(x.col, money) },
      { id: 'value', label: t('ui.sort.value'), key: (x) => shownValue(x.total, x.col.currency, money), kind: 'number' },
      { id: 'order', label: t('ui.sort.order'), key: null },
    ],
    'name',
  );
  const sorted = useSorted(totals, sort, [money]);
  if (!dataset) return null;
  const selected = totals.find((x) => x.col.name === heat.weightBy)?.col ?? null;
  return (
    <Section title={t('value.section')}>
      <div className="hint">{t('value.hint')}</div>
      {totals.length === 0 ? (
        <div className="hint">{t('value.none')}</div>
      ) : (
        <>
          <Select label={t('value.weighBy')} value={selected?.name ?? null} options={options} onChange={(weightBy) => patchHeat({ weightBy })} allowEmpty />
          {selected?.flow === 'net' && <div className="hint">{t('value.netHint')}</div>}
          {totals.some((x) => isMoney(x.col.currency)) && (
            <Segmented
              value={money}
              options={[
                { value: 'usd', label: 'USD' },
                { value: 'eur', label: 'EUR' },
              ]}
              onChange={(m) => patchHeat({ money: m })}
            />
          )}
          <div className="label">{t('value.totals')}</div>
          {totals.length > 1 && <SortControl sort={sort} />}
          {sorted.map((x) => (
            <div className="value-total" key={x.col.name}>
              <span>{valueColumnLabel(x.col, money)}</span>
              <span>{x.total === x.total ? int(shownValue(x.total, x.col.currency, money)) : '…'}</span>
            </div>
          ))}
          {estimated !== null && estimated > 0 && <div className="hint">{t('value.estimated', { pct: num(estimated * 100) })}</div>}
          <div className="hint">{t('value.sources')}</div>
        </>
      )}
    </Section>
  );
}

const NOTHING: { ds: Dataset | null; sums: number[]; estimated: number | null } = { ds: null, sums: [], estimated: null };
