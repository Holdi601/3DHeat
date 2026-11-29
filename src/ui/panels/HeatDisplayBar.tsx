import { useStore } from '../../state/store';
import { heatModeFor } from '../../data/lines';
import type { HeatDisplay } from '../../render/worldHeat';
import { Check, Segmented, Slider } from '../controls';
import { useEngine } from '../EngineContext';
import { num, t } from '../../i18n';
import { lengthText, useUnits } from '../../state/unitsStore';
import { useTileHeat } from '../../render/heatTiles/tileHeat';
import { useBrickCloud } from '../../render/heatBricks/cloud';

/**
 * How the heat is shown, next to which heat: spots over the view, paint on the level, a cloud in the air, or bars
 * standing on the level (render/worldHeat.ts, render/worldBars.ts). Every heat kind works with each; the few settings each display has sit under it.
 */
export function HeatDisplayBar() {
  useUnits();
  const engine = useEngine();
  const mode = useStore((s) => s.mode);
  const heatMode = useStore((s) => heatModeFor(s.mode, s.lines));
  const heat = useStore((s) => s.heat);
  const patchHeat = useStore((s) => s.patchHeat);
  const bounds = useStore((s) => s.dataset?.bounds ?? null);
  // No rows, heat from tiles: the cloud is the core's octree of every row (render/heatBricks/cloud.ts).
  const tilesAlone = useTileHeat((s) => s.on && s.from === 'files') && !bounds;
  const bricks = useBrickCloud();
  if (mode === 'team') return null;
  const supported = engine ? engine.worldHeatSupported() : true;
  const off = !supported ? t('heat.display.unsupported') : undefined;
  const options: Array<{ value: HeatDisplay; label: string; title: string; disabled?: boolean }> = [
    { value: 'sprites', label: t('heat.display.sprites'), title: t('heat.display.spritesTitle') },
    { value: 'surface', label: t('heat.display.surface'), title: off ?? t('heat.display.surfaceTitle'), disabled: !supported },
    { value: 'volume', label: t('heat.display.volume'), title: off ?? t('heat.display.volumeTitle'), disabled: !supported },
    { value: 'bars', label: t('heat.display.bars'), title: off ?? t('heat.display.barsTitle'), disabled: !supported },
  ];
  const display = supported ? heat.display : 'sprites';
  const rate = heatMode === 'heat-difference' && heat.splitRate;
  const lo = bounds && Number.isFinite(bounds.minY) ? bounds.minY : 0;
  const hi = bounds && Number.isFinite(bounds.maxY) ? Math.max(bounds.maxY, lo + 1) : 1000;
  const band = heat.volumeBand;
  return (
    <div className="heat-display" style={{ marginTop: 8 }}>
      <div className="hint" style={{ marginBottom: 4 }}>
        {t('heat.display.label')}
      </div>
      <Segmented value={display} options={options} onChange={(v) => patchHeat({ display: v })} />
      <div className="hint" style={{ marginTop: 4 }}>
        {t(display === 'surface' ? 'heat.display.surfaceHint' : display === 'volume' ? 'heat.display.volumeHint' : display === 'bars' ? 'heat.display.barsHint' : 'heat.display.spritesHint')}
      </div>
      {display === 'volume' && tilesAlone && (
        <div className="hint" style={{ marginTop: 4 }}>
          {!bricks.possible
            ? t('heat.display.bricksNoHeight')
            : engine && !engine.brickCloudSupported()
              ? t('heat.display.bricksNeedGpu')
              : bricks.building
                ? t('heat.display.bricksBuilding', { pct: `${num(Math.round(bricks.fraction * 100))}%` })
                : null}
        </div>
      )}
      {display === 'bars' && tilesAlone && (
        <div className="hint" style={{ marginTop: 4, color: 'var(--warm)' }}>
          {t('heat.display.barsNeedRows')}
        </div>
      )}
      {display === 'bars' && rate && (
        <div className="hint" style={{ marginTop: 4, color: 'var(--warm)' }}>
          {t('heat.display.barsRateNote')}
        </div>
      )}
      {display === 'bars' && (
        <div style={{ marginTop: 6 }}>
          <Segmented
            value={heat.barStyle}
            options={[
              { value: 'hexagons', label: t('heat.display.barHexagons'), title: t('heat.display.barHexagonsTitle') },
              { value: 'columns', label: t('heat.display.barColumns'), title: t('heat.display.barColumnsTitle') },
            ]}
            onChange={(v) => patchHeat({ barStyle: v })}
          />
          <Slider
            label={t('heat.display.barHeight')}
            value={heat.barHeight}
            min={0.1}
            max={4}
            step={0.05}
            format={(v) => `×${num(v, 2)}`}
            onChange={(v) => patchHeat({ barHeight: v })}
          />
          <div className="hint" style={{ marginTop: 4 }}>
            {t('heat.display.barScale')}
          </div>
          <Segmented
            value={heat.barHeightScale}
            options={[
              { value: 'linear', label: t('heat.display.barScaleLinear'), title: t('heat.display.barScaleLinearTitle') },
              { value: 'log', label: t('heat.display.barScaleLog'), title: t('heat.display.barScaleLogTitle') },
            ]}
            onChange={(v) => patchHeat({ barHeightScale: v })}
          />
          <Slider
            label={t('heat.display.barGlowFrom')}
            value={heat.barGlowFrom}
            min={0.5}
            max={1}
            step={0.01}
            format={(v) => `${num(Math.round((1 - v) * 100))}%`}
            onChange={(v) => patchHeat({ barGlowFrom: v })}
          />
          <Slider
            label={t('heat.display.barGlow')}
            value={heat.barGlow}
            min={0}
            max={2}
            step={0.05}
            format={(v) => `${num(Math.round(v * 100))}%`}
            onChange={(v) => patchHeat({ barGlow: v })}
          />
          {heatMode === 'heat-difference' && <div className="hint">{t('heat.display.barsDiffHint')}</div>}
          {heatMode === 'heat-teams' && <div className="hint">{t('heat.display.barsTeamHint')}</div>}
        </div>
      )}
      {display === 'volume' && rate && (
        <div className="hint" style={{ marginTop: 4, color: 'var(--warm)' }}>
          {t('heat.display.rateNote')}
        </div>
      )}
      {display === 'surface' && (
        <div style={{ marginTop: 6 }}>
          <Slider
            label={t('heat.display.surfaceOpacity')}
            value={heat.surfaceOpacity}
            min={0.1}
            max={1}
            step={0.05}
            format={(v) => `${num(Math.round(v * 100))}%`}
            onChange={(v) => patchHeat({ surfaceOpacity: v })}
          />
          <Check label={t('heat.display.projectDown')} title={t('heat.display.projectDownTitle')} checked={heat.projectDown} onChange={(v) => patchHeat({ projectDown: v })} />
        </div>
      )}
      {display === 'volume' && (
        <div style={{ marginTop: 6 }}>
          <Slider
            label={t('heat.display.volumeOpacity')}
            value={heat.volumeOpacity}
            min={0.05}
            max={1}
            step={0.05}
            format={(v) => `${num(Math.round(v * 100))}%`}
            onChange={(v) => patchHeat({ volumeOpacity: v })}
          />
          <Check
            label={t('heat.display.band')}
            title={t('heat.display.bandTitle')}
            checked={band.on}
            onChange={(v) => patchHeat({ volumeBand: v && !band.on && (band.hi <= lo || band.lo >= hi) ? { on: true, lo, hi } : { ...band, on: v } })}
          />
          {band.on && (
            <>
              <Slider label={t('heat.display.bandLow')} value={Math.min(Math.max(band.lo, lo), hi)} min={lo} max={hi} step={(hi - lo) / 200} format={lengthText} onChange={(v) => patchHeat({ volumeBand: { ...band, lo: v } })} />
              <Slider label={t('heat.display.bandHigh')} value={Math.min(Math.max(band.hi, lo), hi)} min={lo} max={hi} step={(hi - lo) / 200} format={lengthText} onChange={(v) => patchHeat({ volumeBand: { ...band, hi: v } })} />
            </>
          )}
          <div className="hint">{t('heat.display.sliceHint')}</div>
        </div>
      )}
    </div>
  );
}
