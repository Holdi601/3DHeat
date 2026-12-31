import { useMemo } from 'react';
import { useStore } from '../../state/store';
import { useNearMiss } from '../../state/nearMissStore';
import { useColumnStore } from '../../data/columnStore';
import { hasNearMisses, nearMissesOf, type NearMissSet } from '../../nearmiss/model';
import { closerOf } from '../../nearmiss/engineHeat';
import { countedOf, filterMisses, sentenceOf, summarize, type MissSummary } from '../../nearmiss/stats';
import { useEngine } from '../EngineContext';
import { Check, Section, Segmented, Slider } from '../controls';
import { int, num, t } from '../../i18n';

const metres = (v: number) => t('nearmiss.unit.m', { n: num(v, v < 10 ? 1 : 0) });

/**
 * The map heat's near misses (docs/near-misses.md), on the Heatmap's Filter page: on or off, where the heat
 * stands, how close a miss must have passed, what is counted, and one sentence on how far shots usually pass by.
 * Shown only for data with near misses.
 */
export function NearMissPanel() {
  const dataset = useStore((s) => s.dataset);
  const nm = useNearMiss();
  const engine = useEngine();
  // Turned on, they are brought into view when none is (they may be far from where the camera was).
  const turn = (p: Parameters<typeof nm.set>[0]) => {
    nm.set(p);
    if (p.on && !nm.on) engine?.showNearMisses();
  };
  // Read again once columns left in the files arrive.
  const columns = useColumnStore((c) => c.version);
  const set = useMemo(() => (dataset && hasNearMisses(dataset) ? nearMissesOf(dataset) : null), [dataset, columns]);
  if (!set || !set.misses.length) return null;
  const closer = closerOf(nm, set);
  const shown = filterMisses(set.misses, { hi: closer, bystanders: nm.bystanders });
  const s = summarize(set, shown, nm.count === 'situations');
  return (
    <Section title={t('nearmiss.title')} defaultOpen={nm.on}>
      <div className="hint">{t('nearmiss.hint')}</div>
      <Check label={t('nearmiss.on')} title={t('nearmiss.onTitle')} checked={nm.on} onChange={(on) => turn({ on })} />
      <div className="label">{t('nearmiss.place.label')}</div>
      <Segmented
        value={nm.place}
        onChange={(place) => turn({ place, on: true })}
        options={[
          { value: 'target', label: t('nearmiss.place.target'), title: t('nearmiss.place.targetTitle') },
          { value: 'shooter', label: t('nearmiss.place.shooter'), title: t('nearmiss.place.shooterTitle'), disabled: !set.hasFrom },
          { value: 'impact', label: t('nearmiss.place.impact'), title: t('nearmiss.place.impactTitle'), disabled: !set.hasImpact },
        ]}
      />
      <Slider
        label={t('nearmiss.closer')}
        value={closer}
        min={0}
        max={set.limits.far}
        step={set.limits.far / 100}
        format={metres}
        hint={t('nearmiss.closerTitle', { near: metres(set.limits.near), far: metres(set.limits.far) })}
        onChange={(v) => nm.set({ closer: v })}
      />
      <div className="label">{t('nearmiss.count.label')}</div>
      <Segmented
        value={nm.count}
        onChange={(count) => nm.set({ count })}
        options={[
          { value: 'situations', label: t('nearmiss.count.situations'), title: t('nearmiss.count.situationsTitle') },
          { value: 'shots', label: t('nearmiss.count.shots'), title: t('nearmiss.count.shotsTitle') },
        ]}
      />
      <div className="label">{t('nearmiss.show.label')}</div>
      <Segmented
        value={nm.show}
        onChange={(show) => turn({ show, on: true })}
        options={[
          { value: 'misses', label: t('nearmiss.show.misses'), title: t('nearmiss.show.missesTitle') },
          { value: 'underFire', label: t('nearmiss.show.underFire'), title: t('nearmiss.show.underFireTitle'), disabled: nm.place === 'impact' },
          { value: 'share', label: t('nearmiss.show.share'), title: t('nearmiss.show.shareTitle'), disabled: nm.place === 'impact' },
        ]}
      />
      {set.misses.some((m) => m.role === 'bystander') && (
        <Check label={t('nearmiss.bystanders')} title={t('nearmiss.bystandersTitle')} checked={nm.bystanders} onChange={(bystanders) => nm.set({ bystanders })} />
      )}
      <PassBy s={s} upTo={closer} />
      {nm.on && nm.place !== 'target' && <Unplaced set={set} place={nm.place} />}
      <WallsUnchecked set={set} />
    </Section>
  );
}

/** Misses converted without the level: walls were not looked at, so none of them says "stopped by cover". */
function WallsUnchecked({ set }: { set: NearMissSet }) {
  const n = set.misses.filter((m) => m.wallsUnchecked).length;
  return n ? <div className="hint">{t('nearmiss.wallsUnchecked', { n })}</div> : null;
}

function Unplaced({ set, place }: { set: NearMissSet; place: 'shooter' | 'impact' }) {
  const n = set.misses.filter((m) => (place === 'shooter' ? !m.from : !m.impact)).length;
  return n ? <div className="hint">{t('nearmiss.unplaced', { n })}</div> : null;
}

/** One sentence, the counted line and a small histogram of the miss distance. */
export function PassBy({ s, upTo = s.far, band = '' }: { s: MissSummary; upTo?: number; band?: string }) {
  if (!s.shots) return <div className="hint">{t('nearmiss.passBy.none')}</div>;
  return (
    <div className="nearmiss-passby">
      <div>
        <b>{sentenceOf(s, band)}</b>
      </div>
      <div className="hint">
        {t('nearmiss.passBy.median', { d: metres(s.median), a: metres(s.p25), b: metres(s.p75) })}. {countedOf(s, Math.min(upTo, s.far))}
      </div>
      <Histogram s={s} />
    </div>
  );
}

export function Histogram({ s }: { s: MissSummary }) {
  const most = Math.max(1, ...s.hist);
  // The axis in words under the bars: from 0 on the left to the farthest counted on the right, and what a bar's
  // height is. Without them the chart was eleven bars with nothing to read them by.
  return (
    <div className="nearmiss-chart">
      <div className="nearmiss-hist" title={t('nearmiss.passBy.histTitle', { far: metres(s.far) })} style={{ display: 'flex', alignItems: 'flex-end', gap: 2, height: 32, margin: '4px 0' }}>
        {s.hist.map((c, i) => (
          <div key={i} title={`${metres((s.far * i) / s.hist.length)}–${metres((s.far * (i + 1)) / s.hist.length)}: ${int(c)}`} style={{ flex: 1, height: `${Math.max(c ? 6 : 1, (c / most) * 100)}%`, background: 'var(--accent, #e85)', opacity: c ? 0.85 : 0.2 }} />
        ))}
      </div>
      <div className="nearmiss-axis hint" style={{ display: 'flex', justifyContent: 'space-between', gap: 6, fontSize: 10, lineHeight: 1.2 }}>
        <span>{metres(0)}</span>
        <span style={{ textAlign: 'center' }}>{t('nearmiss.passBy.axis')}</span>
        <span>{metres(s.far)}</span>
      </div>
    </div>
  );
}
