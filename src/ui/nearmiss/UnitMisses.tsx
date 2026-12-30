import { useMemo } from 'react';
import type { Dataset } from '../../state/types';
import { useNearMiss } from '../../state/nearMissStore';
import { useColumnStore } from '../../data/columnStore';
import { hasNearMisses, nearMissesOf, type NearMiss, type NearMissSet } from '../../nearmiss/model';
import { groupMisses, summarize } from '../../nearmiss/stats';
import { Section, Segmented } from '../controls';
import { RangeSlider } from '../vehicle/RangeSlider';
import { PassBy } from './NearMissPanel';
import { t } from '../../i18n';
import { SPAN_BINS, type FieldSpan } from '../../vehicle/mass/analyze';

/** The near misses of one unit (every person's for a person's figure). */
function useUnitMisses(dataset: Dataset | null, vehicle: string | null, figure: string | null): { set: NearMissSet; own: NearMiss[] } | null {
  // Read again once columns left in the files arrive.
  const columns = useColumnStore((c) => c.version);
  return useMemo(() => {
    if (!dataset || !vehicle || !hasNearMisses(dataset)) return null;
    const set = nearMissesOf(dataset);
    const own = set.misses.filter((m) => figure === 'soldier' || m.vehicle === vehicle);
    return own.length ? { set, own } : null;
  }, [dataset, vehicle, figure, columns]);
}

/** Hits, narrowly missed or both: on the Vehicles Display page, at the head of the look section. */
export function UnitShowSwitch({ dataset, vehicle, figure }: { dataset: Dataset | null; vehicle: string | null; figure: string | null }) {
  const nm = useNearMiss();
  const u = useUnitMisses(dataset, vehicle, figure);
  if (!u) return null;
  return (
    <div style={{ marginBottom: 8 }}>
      <div className="label">{t('nearmiss.unitShow.label')}</div>
      <Segmented
        value={nm.unitShow}
        onChange={(unitShow) => nm.set({ unitShow })}
        options={[
          { value: 'hits', label: t('nearmiss.unitShow.hits') },
          { value: 'misses', label: t('nearmiss.unitShow.misses'), title: t('nearmiss.unitShow.missesTitle') },
          { value: 'both', label: t('nearmiss.unitShow.both'), title: t('nearmiss.unitShow.missesTitle') },
        ]}
      />
    </div>
  );
}

/** The miss distance range of the misses drawn round the unit: on the Vehicles Filter page. */
export function UnitMissRange({ dataset, vehicle, figure }: { dataset: Dataset | null; vehicle: string | null; figure: string | null }) {
  const nm = useNearMiss();
  const u = useUnitMisses(dataset, vehicle, figure);
  const span = useMemo<FieldSpan | null>(() => {
    if (!u) return null;
    const hi = u.set.limits.far;
    const bins = new Array<number>(SPAN_BINS).fill(0);
    for (const m of u.own) bins[Math.min(SPAN_BINS - 1, Math.floor((m.distance / (hi || 1)) * SPAN_BINS))]++;
    return { lo: 0, hi, bins, unknown: 0 };
  }, [u]);
  if (!u || !span || nm.unitShow === 'hits') return null;
  const r = nm.unitRange;
  return (
    <Section title={t('nearmiss.unitRange')} defaultOpen>
      <RangeSlider
        name="nearmiss.unitRange"
        label={t('nearmiss.unitRange')}
        title={t('nearmiss.unitRangeTitle')}
        unit="m"
        digits={span.hi < 10 ? 2 : 0}
        span={span}
        value={r ? [r[0], r[1]] : undefined}
        onChange={(v) => nm.set({ unitRange: v ? [v[0] ?? 0, v[1] ?? Infinity] : null })}
        unknownToo={false}
        onUnknown={() => {}}
      />
    </Section>
  );
}

/** How far shots pass by, for the unit shown: on the Vehicles Analyse page. */
export function PassBySection({ dataset, vehicle, figure }: { dataset: Dataset | null; vehicle: string | null; figure: string | null }) {
  const nm = useNearMiss();
  const u = useUnitMisses(dataset, vehicle, figure);
  if (!u) return null;
  const r = nm.unitRange;
  const own = r ? u.own.filter((m) => m.distance >= r[0] && m.distance <= r[1]) : u.own;
  const all = summarize(u.set, own);
  const groups = groupMisses(u.set, own, nm.groupBy);
  return (
    <Section title={t('nearmiss.passBy.title')} defaultOpen>
      <PassBy s={all} upTo={r?.[1]} />
      <div className="label">{t('nearmiss.passBy.by')}</div>
      <Segmented
        value={nm.groupBy}
        onChange={(groupBy) => nm.set({ groupBy })}
        options={[
          { value: 'band', label: t('nearmiss.passBy.band') },
          { value: 'weapon', label: t('nearmiss.passBy.weapon') },
          { value: 'shooter', label: t('nearmiss.passBy.shooter') },
          { value: 'vehicle', label: t('nearmiss.passBy.vehicle') },
        ]}
      />
      {groups.slice(0, 12).map((g) => (
        <div key={g.key} style={{ marginTop: 6 }}>
          <div className="hint">{g.label}</div>
          <PassBy s={g.summary} upTo={r?.[1]} band={nm.groupBy === 'band' ? g.label : ''} />
        </div>
      ))}
    </Section>
  );
}
