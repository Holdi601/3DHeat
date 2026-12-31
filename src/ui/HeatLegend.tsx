/**
 * The heat's colour scale over the view: what a colour means in numbers, and
 * the lock that keeps it while the view changes (docs/heatmap.md#the-scale).
 *
 * Sequential for the heat (none, the middle, the top), diverging for the
 * difference (the − side's arm, nothing in the middle, the + side's arm, each
 * named), the rate map's share won around the overall one. The colours are the
 * ramps the composite draws with (HeatSettings.scheme), so the legend cannot
 * disagree with the picture. The numbers are rows per area from the sprite's
 * mass (render/heatScale.ts): worked out when a setting changes, never per frame.
 */

import { teamName } from './replay/replayView';
import { useMemo } from 'react';
import { heatModeFor } from '../data/lines';
import { wonLostOf } from '../data/wonLost';
import { int, lang, num, t, useLang } from '../i18n';
import { heatScale, type HeatScale } from '../render/heatScale';
import { overallShare } from '../render/rateMap';
import { barHeightInverse, barLogRange, barWidth } from '../render/worldBars';
import { lengthText, useUnits } from '../state/unitsStore';
import { unitsPerMetre } from './replay/replayData';
import { roundsOfSplit } from '../match/roundSplit';
import { useSplitStatus } from '../state/splitStatus';
import { useTileHeat } from '../render/heatTiles/tileHeat';
import { useStore } from '../state/store';
import { pairSideOf } from '../versus/pair';
import type { ColorStop } from '../state/types';
import { useEngine } from './EngineContext';
import { useShell } from './shell/shellStore';

const css = (s: ColorStop) => `rgba(${s.rgb[0]}, ${s.rgb[1]}, ${s.rgb[2]}, ${s.alpha})`;

/** A ramp's stops as gradient stops from `from` % to `to` %. */
function stops(ramp: ColorStop[], from: number, to: number): string[] {
  return [...ramp].sort((a, b) => a.pos - b.pos).map((s) => `${css(s)} ${(from + (to - from) * s.pos).toFixed(2)}%`);
}

/** A number for the legend: two significant digits, compact past ten thousand. */
export function legendNumber(v: number): string {
  if (!Number.isFinite(v)) return '—';
  if (v === 0) return '0';
  const a = Math.abs(v);
  try {
    return new Intl.NumberFormat(lang(), a >= 1e4 ? { notation: 'compact', maximumSignificantDigits: 2 } : { maximumSignificantDigits: 2 }).format(v);
  } catch {
    return num(v, a >= 10 ? 0 : 2);
  }
}

/** The unit line under the scale. */
function unitText(scale: HeatScale): string {
  const area = scale.area >= 1e6 ? 'km' : 'm100';
  return t(`heat.legend.per.${scale.unit}`, { area: t(`heat.legend.area.${area}`) });
}

/** The scale as the picture has it now, for the legend over the view and for the one in the docks' bar (docks/Scale.tsx). */
export function useLegendScale() {
  const engine = useEngine();
  const dataset = useStore((s) => s.dataset);
  const mode = useStore((s) => heatModeFor(s.mode, s.lines));
  const heat = useStore((s) => s.heat);
  const upm = dataset ? unitsPerMetre(dataset) : 1;
  useUnits();
  const split = useStore((s) => s.split);
  const positiveTeams = useStore((s) => s.positiveTeams);
  const negativeTeams = useStore((s) => s.negativeTeams);
  const status = useSplitStatus();

  const difference = mode === 'heat-difference';
  const rate = difference && heat.splitRate;
  const shares = difference && heat.splitShares && !rate;
  const counts = heat.splitPer === 'matches' && status.positiveMatches > 0 && status.negativeMatches > 0
    ? { per: 'matches' as const, positive: status.positiveMatches, negative: status.negativeMatches }
    : { per: 'rows' as const, positive: status.positive, negative: status.negative };
  // Bars: height and colour on the bars' own scale, straight or log (render/webgpu/worldBars.ts), not the response.
  const bars = heat.display === 'bars';
  const barsLog = bars && heat.barHeightScale === 'log';
  const response = bars ? 'linear' : heat.response;
  const linearScale = useMemo(
    () =>
      heatScale({
        saturation: heat.saturation,
        response,
        floor: heat.floor,
        kernel: {
          // In metres, whatever the map counts in (a CS2 map's units are inches).
          radius: heat.radius / upm,
          minPx: heat.minPixelRadius,
          maxPx: heat.maxPixelRadius,
          zoomInvariant: heat.zoomInvariant,
          center: heat.centerIntensity,
          edge: heat.edgeIntensity,
          falloff: heat.falloff,
          smooth: heat.smoothRamp,
          curve: heat.useCurve ? heat.curve : null,
        },
        rawHeat: mode === 'heat-lines' || !!heat.weightBy,
        shares: shares ? counts : null,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [heat.saturation, response, heat.floor, heat.radius, upm, heat.minPixelRadius, heat.maxPixelRadius, heat.zoomInvariant, heat.centerIntensity, heat.edgeIntensity, heat.falloff, heat.smoothRamp, heat.useCurve, heat.curve, heat.weightBy, mode, shares, counts.per, counts.positive, counts.negative],
  );
  // The bars' log scale: the middle tick where a bar stands half as tall as the tallest (worldBars.ts barHeightOf).
  const range = barsLog ? barLogRange(heat.saturation, engine?.barsOneRow ?? 0) : 1;
  const scale: HeatScale = barsLog
    ? {
        ...linearScale,
        ticks: linearScale.ticks.map((k, i) => {
          if (i === 0) return k;
          const f = barHeightInverse(i === 1 ? 0.5 : 1, true, range) / (i === 1 ? 0.5 : 1);
          return { ...k, heat: k.heat * f, value: k.value * f };
        }),
      }
    : linearScale;
  const { positive, negative } = heat.scheme;
  const gradient = difference
    ? `linear-gradient(to right, ${[...stops(negative, 50, 0).reverse(), ...stops(positive, 50, 100)].join(', ')})`
    : `linear-gradient(to right, ${stops(positive, 0, 100).join(', ')})`;
  return { dataset, mode, heat, upm, split, positiveTeams, negativeTeams, status, difference, rate, bars, barsLog, scale, gradient };
}

/** Whether the docks' bar has the scale: one side only, so one ramp says it all. The others keep theirs over the view. */
export const scaleInBar = (docks: boolean, mode: string, bars: boolean): boolean => docks && !bars && (mode === 'heat-simple' || mode === 'heat-lines');

export function HeatLegend() {
  useLang();
  const engine = useEngine();
  const { dataset, mode, heat, upm, split, positiveTeams, negativeTeams, status, difference, rate, bars, barsLog, scale, gradient } = useLegendScale();
  const docks = useShell((s) => s.layout === 'docks');
  // Heat from tiles alone (no rows loaded): a count is one row's sprite, so the numbers hold; the
  // sides are the pyramid's groups.
  const tilesOn = useTileHeat((s) => s.on);
  const channels = useTileHeat((s) => s.channels);

  if ((!dataset && !tilesOn) || !heat.showLegend || scaleInBar(docks, mode, bars) || (mode !== 'heat-simple' && mode !== 'heat-difference' && mode !== 'heat-lines')) return null;

  // What each side of a difference is.
  const wl = difference && dataset ? wonLostOf(split, dataset) : null;
  const two = difference && dataset ? roundsOfSplit(split, dataset) : null;
  const labels = dataset?.teamLabels ?? channels;
  const teamNames = (ix: number[]) => {
    // Bare colours in the reader's language (DESIGN.md RA-8): never "red" in a German legend.
    const names = ix.map((i) => (dataset ? teamName(dataset, i) || String(labels[i] ?? i) : String(labels[i] ?? i)));
    return names.length > 2 ? t('heat.legend.teams', { first: names[0], more: names.length - 1 }) : names.join(', ');
  };
  const pair = split.kind === 'categories' ? split.pair : undefined;
  const plusName = pair ? pair.groups[pairSideOf(split as { positive: number[]; negative: number[] }) === 'second' ? 1 : 0].label : wl ? t('heat.legend.won') : two ? t('heat.diffBar.round', { n: int(two[0]) }) : split.kind === 'teams' ? teamNames(positiveTeams) || '+' : t('heat.legend.plus');
  const minusName = pair ? (pairSideOf(split as { positive: number[]; negative: number[] }) === 'both' ? pair.groups[1].label : '—') : wl ? t('heat.legend.lost') : two ? t('heat.diffBar.round', { n: int(two[1]) }) : split.kind === 'teams' ? teamNames(negativeTeams) || '−' : t('heat.legend.minus');

  let ticks: { at: number; text: string }[];
  if (rate) {
    const overall = overallShare(status.positive, status.negative);
    const pct = (v: number) => `${num(Math.min(100, Math.max(0, v * 100)), 0)}%`;
    ticks = [
      { at: 0, text: pct(overall - heat.rateSpan) },
      { at: 50, text: pct(overall) },
      { at: 100, text: pct(overall + heat.rateSpan) },
    ];
  } else if (difference) {
    const [, mid, top] = scale.ticks;
    const v = (k: typeof mid) => (scale.unit === 'heat' ? legendNumber(k.heat) : legendNumber(k.value));
    ticks = [
      { at: 0, text: `${top.orMore ? '≤' : ''}−${v(top)}` },
      { at: 50 - mid.pos * 50, text: `−${v(mid)}` },
      { at: 50, text: '0' },
      { at: 50 + mid.pos * 50, text: `+${v(mid)}` },
      { at: 100, text: `${top.orMore ? '≥' : ''}+${v(top)}` },
    ];
  } else {
    ticks = scale.ticks.map((k) => ({
      at: k.pos * 100,
      text: `${k.orMore ? '≥' : ''}${scale.unit === 'heat' ? legendNumber(k.heat) : legendNumber(k.value)}`,
    }));
  }

  const locked = heat.exposureLocked;
  const title = rate ? t('heat.legend.rateTitle') : difference ? t('heat.legend.diffTitle') : bars ? t('heat.display.barsLegendTitle') : t('heat.legend.title');
  return (
    <div className="heat-legend" data-testid="heat-legend" role="figure" aria-label={title}>
      <div className="heat-legend-head">
        <span>{title}</span>
        <button
          className={`heat-legend-lock${locked ? ' on' : ''}`}
          data-testid="heat-legend-lock"
          aria-pressed={locked}
          title={t(locked ? 'heat.legend.unlockTitle' : 'heat.legend.lockTitle')}
          onClick={() => engine?.lockExposure(!locked)}
        >
          {t(locked ? 'heat.legend.locked' : 'heat.legend.lock')}
        </button>
      </div>
      {difference && (
        <div className="heat-legend-sides">
          <span title={minusName}>− {minusName}</span>
          <span title={plusName}>{plusName} +</span>
        </div>
      )}
      <div className="heat-legend-bar" style={{ background: gradient }}>
        {difference && <i className="heat-legend-mid" />}
      </div>
      <div className="heat-legend-ticks">
        {ticks.map((k, i) => (
          <span key={i} style={{ left: `${k.at}%` }} className={i === 0 ? 'first' : i === ticks.length - 1 ? 'last' : undefined}>
            {k.text}
          </span>
        ))}
      </div>
      <div className="heat-legend-unit" data-testid="heat-legend-unit">
        {rate ? t('heat.legend.per.rate') : unitText(scale)}
        {locked && <> · {t('heat.legend.lockedAt', { value: legendNumber(heat.saturation) })}</>}
      </div>
      {bars && !rate && (
        <div className="heat-legend-unit" data-testid="heat-legend-bars">
          {t(barsLog ? 'heat.display.barsLegendLog' : 'heat.display.barsLegendLinear')}
        </div>
      )}
      {bars && !rate && (
        <div className="heat-legend-unit" data-testid="heat-legend-bar-width">
          {t('heat.display.barsLegendWidth', { value: lengthText(barWidth(heat) / upm) })}
        </div>
      )}
    </div>
  );
}
