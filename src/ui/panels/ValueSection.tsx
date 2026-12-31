import { useEffect, useMemo, useState } from 'react';
import { currencyUnit, isMoney, shownValue, valueColumnsOf, type ValueColumn } from '../../data/cost';
import { int, num, t } from '../../i18n';
import { useStore } from '../../state/store';
import type { Dataset } from '../../state/types';
import { Section, Segmented, Select } from '../controls';
import { SortControl } from '../sort/SortControl';
import { useSort, useSorted } from '../sort/useSort';
import { inFrames } from '../../data/slices';
import { valueTotalSteps } from '../../data/valueTotals';

/** A value column said in words: what it counts and in what. */
export function valueColumnLabel(c: ValueColumn, money: 'usd' | 'eur' = 'usd'): string {
  const kind = c.flow === 'net' ? t('value.kind.net') : c.flow === 'earn' ? t('value.kind.earn') : t(`value.kind.${c.kind ?? 'total'}`);
  return t('value.column', { kind, unit: currencyUnit(c.currency, money) });
}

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
    // A slice of rows a step, run between the viewer's frames in what their budget leaves (`inFrames`).
    function* sum(): Generator<void, void, void> {
      const r = yield* valueTotalSteps(ds!, cols.map((c) => c.name));
      if (!stop) setDone({ ds: ds!, ...r });
    }
    const run = sum();
    void inFrames(run);
    return () => {
      stop = true;
      run.return();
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
