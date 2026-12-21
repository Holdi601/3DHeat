import { stopToCss } from '../../render/colors';
import type { ColorStop } from '../../state/types';
import { int, num, t } from '../../i18n';
import { legendStops, NO_DATA_CSS } from '../../vehicle/mass/client';
import type { HeatLegend } from '../../vehicle/mass/heat';

/** A heat value with its unit: a density per m² (a share of each set's hits when two sets are compared), a rate in per cent. */
function heatTick(l: HeatLegend, v: number): string {
  if (!Number.isFinite(v)) return '-';
  const d = Math.abs(v) >= 100 ? 0 : Math.abs(v) >= 10 ? 1 : 2;
  if (l.value === 'rate') return t('vhits.heat.unitRate', { v: num(v, 0) });
  if (l.diff) return t('vhits.heat.unitShare', { v: num(v, d) });
  return t(l.value === 'damage' ? 'vhits.heat.unitDamage' : 'vhits.heat.unitDensity', { v: num(v, d) });
}

/** The surface heat's legend: its ramp (the heatmap's colours, or blue to red for a difference), ends, hits and radius. */
export function HeatLegendView({ legend, scheme }: { legend: HeatLegend; scheme: ColorStop[] }) {
  const ramp = legend.diverging
    ? `linear-gradient(90deg, ${legendStops(true)})`
    : `linear-gradient(90deg, ${[...scheme].sort((a, b) => a.pos - b.pos).map((st) => `${stopToCss(st)} ${(st.pos * 100).toFixed(1)}%`).join(', ')})`;
  return (
    <div className="vhits-legend" data-vhits="heat-legend">
      <div className="vhits-legend-title">{legend.diff ? t('vhits.heat.diffTitle', { value: t(`vhits.heat.v.${legend.value}`) }) : t(`vhits.heat.v.${legend.value}`)}</div>
      <div className="vhits-legend-bar" style={{ background: ramp }} />
      <div className="vhits-legend-ticks">
        <span>{heatTick(legend, legend.lo)}</span>
        {legend.diverging && <span>{heatTick(legend, 0)}</span>}
        <span>{heatTick(legend, legend.hi)}</span>
      </div>
      <div className="hint">
        {legend.diff ? t('vhits.heat.hitsAB', { a: int(legend.hits), b: int(legend.hitsB) }) : t('vhits.heat.hits', { n: int(legend.hits) })}
        {legend.off > 0 && <> · {t('vhits.heat.off', { n: int(legend.off) })}</>}
        {' · '}
        {t('vhits.heat.radiusIs', { cm: num(legend.radius * 100, 0) })}
      </div>
      {legend.value === 'rate' && (
        <div className="hint">
          <i className="vhits-swatch" style={{ background: NO_DATA_CSS }} /> {t('vhits.heat.rateNoData')}
        </div>
      )}
    </div>
  );
}
