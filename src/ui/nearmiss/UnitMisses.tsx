import { useMemo } from 'react';
import type { Dataset } from '../../state/types';
import { useNearMiss } from '../../state/nearMissStore';
import { useColumnStore } from '../../data/columnStore';
import { hasNearMisses, nearMissesOf, type MissKind, type NearMiss, type NearMissSet } from '../../nearmiss/model';
import { MISS_KINDS, MISS_LOOK, missCss } from '../../nearmiss/look';
import { groupMisses, summarize } from '../../nearmiss/stats';
import { Section, Segmented } from '../controls';
import { RangeSlider } from '../vehicle/RangeSlider';
import { PassBy } from './NearMissPanel';
import { t } from '../../i18n';
import './nearmiss.css';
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
        label={t('nearmiss.unitRangeLabel')}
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
      {/* One group that is everything would only say the same again under the sentence above. */}
      {(groups.length > 1 || groups[0]?.summary.shots !== all.shots) && groups.slice(0, 12).map((g) => (
        <div key={g.key} style={{ marginTop: 6 }}>
          <div className="hint">{g.label}</div>
          <PassBy s={g.summary} upTo={r?.[1]} band={nm.groupBy === 'band' ? g.label : ''} />
        </div>
      ))}
    </Section>
  );
}

/** A kind's mark as the view draws it (`nearmiss/look.ts`), small, for the legend. */
export function MissIcon({ kind }: { kind: MissKind }) {
  const look = MISS_LOOK[kind];
  const fill = missCss(kind);
  const stroke = 'rgba(0, 0, 0, 0.6)';
  let mark;
  if (look.shape === 'diamond') mark = <polygon points="6,0.8 11.2,6 6,11.2 0.8,6" fill={fill} stroke={stroke} />;
  else if (look.shape === 'up') mark = <polygon points="6,0.8 11.2,11 0.8,11" fill={fill} stroke={stroke} />;
  else if (look.shape === 'down') mark = <polygon points="0.8,1 11.2,1 6,11.2" fill={fill} stroke={stroke} />;
  else if (look.shape === 'ring') mark = <circle cx="6" cy="6" r="3.9" fill="none" stroke={fill} strokeWidth="2.6" />;
  else mark = <rect x="1.5" y="1.5" width="9" height="9" fill={fill} stroke={stroke} />;
  return (
    <svg className="miss-icon" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
      {mark}
    </svg>
  );
}

/**
 * What the marks round the unit are, by kind, with how many of each are drawn: over the Vehicles view, under the
 * hits' legend, while misses are shown. Only the kinds the unit has; the counts are the marks drawn (the miss
 * distance range applied).
 */
export function MissLegend({ dataset, vehicle, figure }: { dataset: Dataset | null; vehicle: string | null; figure: string | null }) {
  const nm = useNearMiss();
  const u = useUnitMisses(dataset, vehicle, figure);
  const counts = useMemo(() => (u ? missKindCounts(u.own, nm.unitRange) : null), [u, nm.unitRange]);
  if (!u || !counts || nm.unitShow === 'hits') return null;
  return <MissLegendBody counts={counts} both={nm.unitShow === 'both'} />;
}

/** The legend's lines, from the counts alone (so its order is tested without a match). */
export function MissLegendBody({ counts, both }: { counts: Record<MissKind, number>; both: boolean }) {
  const kinds = MISS_KINDS.filter((k) => counts[k] > 0);
  if (!kinds.length) return null;
  return (
    <div className="vehicle-legend miss-legend" data-nearmiss="unit-legend">
      {/* The hit's own mark first, apart from the misses: it is no kind of miss and has no count here (the hits are
          counted in the legend above). Under the title it read as a kind of miss whose number was missing. */}
      {both && (
        <div data-nearmiss="legend-hit">
          <svg className="miss-icon" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
            <circle cx="6" cy="6" r="4.6" fill="rgb(235, 235, 235)" stroke="rgb(20, 20, 26)" strokeWidth="1.6" />
          </svg>
          {t('nearmiss.legend.hit')}
        </div>
      )}
      <div className="vehicle-hud-sub">{t('nearmiss.legend.title')}</div>
      {kinds.map((k) => (
        <div key={k}>
          <MissIcon kind={k} />
          {t(`nearmiss.legend.${k}`)} <span className="vehicle-filter-n">{counts[k]}</span>
        </div>
      ))}
    </div>
  );
}

/** Marks drawn per kind: misses with a place round the unit, within the distance range. */
export function missKindCounts(own: readonly NearMiss[], range: readonly [number, number] | null): Record<MissKind, number> {
  const out: Record<MissKind, number> = { beside: 0, over: 0, under: 0, short: 0, cover: 0 };
  for (const m of own) {
    if (!m.local) continue;
    if (range && (m.distance < range[0] || m.distance > range[1])) continue;
    out[m.kind]++;
  }
  return out;
}
