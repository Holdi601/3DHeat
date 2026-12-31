import { num, t } from '../../i18n';
import { useStore } from '../../state/store';
import type { FarMode } from '../../render/symbols/lod';
import type { FogMode } from '../../state/store';
import type { SymbolStyle } from '../../render/symbols/affiliation';
import { Check, Segmented, Select, Slider } from '../controls';
import { OUTCOME_COLOURS } from '../../vehicle/scene';
import { OUTCOMES } from '../../vehicle/hits';
import { MARK_SCALE_MAX, MARK_SCALE_MIN } from '../../figures/hitmarks';
import { useShotsPart } from '../replay/ShotsPanel';
import { FIRE_LEGEND, FLOOD_LEGEND } from '../../figures/fires';
import { burningCount, firesSoon } from '../../data/fires';
import { matchOfSession } from '../../data/matchRows';
import { usePlayhead } from '../replay/hooks';
import { dropsFalling, dropsOf } from '../../data/drops';
import { unitGroupsPresent, unitsOutAt } from '../../data/unitGroups';
import { LevelDamageControl } from './LevelDamageControl';
import { DetailDistanceSetting, ModelDetailSetting, UnitModels } from './UnitModels';

const swatch = (c: readonly number[]) => `rgb(${c.map((v) => Math.round(Math.min(1, v) * 255)).join(',')})`;

/**
 * The figures' controls, the same settings wherever they are shown (the team
 * panel, the match replay): figures instead of boxes, the unit models (game
 * models or simple figures, `UnitModels`), their size as a
 * multiple of true size, the smallest they are drawn on screen, and what
 * they become far off - their model, an arrow of their kind, or a map
 * symbol (`render/symbols/`).
 */
export function FigureControls({ toggle = true }: { toggle?: boolean }) {
  const figures = useStore((s) => s.team.figures);
  const figureScale = useStore((s) => s.team.figureScale);
  const figurePixels = useStore((s) => s.team.figurePixels);
  const farMode = useStore((s) => s.team.farMode);
  const fogMode = useStore((s) => s.team.fogMode);
  const symbolStyle = useStore((s) => s.team.symbolStyle);
  const symbolPx = useStore((s) => s.team.symbolPx);
  const mySide = useStore((s) => s.team.mySide);
  const others = useStore((s) => s.team.symbolOthers);
  const ticks = useStore((s) => s.team.symbolTicks);
  const weaponMarks = useStore((s) => s.team.weaponMarks);
  const fires = useStore((s) => s.team.fires);
  const hitMarks = useStore((s) => s.team.hitMarks);
  const hitMarkSeconds = useStore((s) => s.team.hitMarkSeconds);
  const hitMarkFloat = useStore((s) => s.team.hitMarkFloat);
  const hitMarkScale = useStore((s) => s.team.hitMarkScale);
  const aimLines = useStore((s) => s.team.aimLines);
  const teams = useStore((s) => s.dataset?.teamLabels ?? null);
  const patchTeam = useStore((s) => s.patchTeam);
  const shotsPart = useShotsPart();
  return (
    <>
      {toggle && (
        <Check
          label={t('heat.teamPanel.figures')}
          checked={figures}
          onChange={(v) => patchTeam({ figures: v })}
          title={t('heat.teamPanel.figuresTitle')}
        />
      )}
      {/* First, where people look for it: game models or simple figures (and what is used now). */}
      <UnitModels />
      <ModelDetailSetting />
      <DetailDistanceSetting />
      {figures && (
        <>
          <Slider
            label={t('heat.teamPanel.figureScale')}
            value={figureScale}
            min={0.25}
            max={20}
            logarithmic
            onChange={(v) => patchTeam({ figureScale: v })}
            format={(v) => `${num(v, v < 10 ? 2 : 1)}×`}
            hint={t('units.figures.scaleHint')}
          />
          <Slider
            label={t('heat.teamPanel.figurePixels')}
            value={figurePixels}
            min={0}
            max={200}
            step={1}
            onChange={(v) => patchTeam({ figurePixels: v })}
            format={(v) => (v < 0.5 ? t('heat.teamPanel.trueSize') : t('heat.teamPanel.pixels', { value: num(v, 0) }))}
            hint={t('heat.teamPanel.figurePixelsHint')}
          />
          <div className="field">
            <div className="label">
              <span>{t('far.label')}</span>
            </div>
            <Segmented<FarMode>
              value={farMode}
              options={(['figure', 'arrow', 'symbol'] as const).map((m) => ({ value: m, label: t(`far.${m}`), title: t(`far.${m}Title`) }))}
              onChange={(v) => patchTeam({ farMode: v })}
            />
          </div>
          <div className="field">
            <div className="label">
              <span>{t('far.fog')}</span>
            </div>
            <Segmented<FogMode>
              value={fogMode}
              options={(
                [
                  ['fade', 'fogFade'],
                  ['lastKnown', 'fogLastKnown'],
                  ['off', 'fogOff'],
                ] as const
              ).map(([m, k]) => ({ value: m, label: t(`far.${k}`), title: t(`far.${k}Title`) }))}
              onChange={(v) => patchTeam({ fogMode: v })}
            />
          </div>
          {farMode === 'symbol' && (
            <>
              <Select<SymbolStyle>
                label={t('far.style')}
                value={symbolStyle}
                options={(['nato', 'russian', 'map', 'mono'] as const).map((s) => ({ value: s, label: t(`far.style.${s}`) }))}
                onChange={(v) => v && patchTeam({ symbolStyle: v })}
              />
              <Slider
                label={t('far.symbolPx')}
                value={symbolPx}
                min={12}
                max={64}
                step={1}
                onChange={(v) => patchTeam({ symbolPx: v })}
                format={(v) => t('heat.teamPanel.pixels', { value: num(v, 0) })}
                hint={t('far.symbolHint')}
              />
              {teams && teams.length > 0 && (
                <Select<string>
                  label={t('far.mySide')}
                  value={String(mySide)}
                  options={[{ value: '-1', label: t('far.mySideAuto') }, ...teams.map((l, i) => ({ value: String(i), label: l || `#${i + 1}` }))]}
                  onChange={(v) => patchTeam({ mySide: v === null ? -1 : Number(v) })}
                />
              )}
              <Segmented<'hostile' | 'neutral'>
                value={others}
                options={[
                  { value: 'hostile', label: t('far.othersHostile'), title: t('far.othersTitle') },
                  { value: 'neutral', label: t('far.othersNeutral'), title: t('far.othersTitle') },
                ]}
                onChange={(v) => patchTeam({ symbolOthers: v })}
              />
              <Check label={t('far.ticks')} checked={ticks} onChange={(v) => patchTeam({ symbolTicks: v })} />
            </>
          )}
          <Check label={t('far.weaponMarks')} checked={weaponMarks} onChange={(v) => patchTeam({ weaponMarks: v })} title={t('far.weaponMarksTitle')} />
          <UnitLegend />
          {/* In Match of the new layout these switches are in "Shots and hits" (ui/replay/ShotsPanel.tsx); the legends stay here. */}
          {!shotsPart && <Check label={t('far.fires')} checked={fires} onChange={(v) => patchTeam({ fires: v })} title={t('far.firesTitle')} />}
          {fires && <FireLegend />}
          <LevelDamageControl />
          {!shotsPart && <Check label={t('far.hitMarks')} checked={hitMarks} onChange={(v) => patchTeam({ hitMarks: v })} title={t('far.hitMarksTitle')} />}
          {hitMarks && (
            <>
              {!shotsPart && <Slider
                label={t('far.hitMarkSeconds')}
                value={hitMarkSeconds > 0 ? hitMarkSeconds : 300}
                min={1}
                max={300}
                logarithmic
                onChange={(v) => patchTeam({ hitMarkSeconds: v >= 299 ? 0 : Math.round(v) })}
                format={(v) => (v >= 299 ? t('far.hitMarkWhole') : `${num(v, 0)} s`)}
              />}
              {!shotsPart && <Check label={t('far.hitMarkFloat')} checked={hitMarkFloat} onChange={(v) => patchTeam({ hitMarkFloat: v })} title={t('far.hitMarkFloatTitle')} />}
              {!shotsPart && <Slider
                label={t('far.hitMarkScale')}
                hint={t('far.hitMarkScaleTitle')}
                value={hitMarkScale}
                min={MARK_SCALE_MIN}
                max={MARK_SCALE_MAX}
                logarithmic
                onChange={(v) => patchTeam({ hitMarkScale: Math.abs(v - 1) < 0.04 ? 1 : v })}
                format={(v) => `${num(v, v < 10 ? 2 : 1)}×`}
              />}
              <div className="hit-mark-legend looks">
                <span className="hit-mark-legend-head">{t('far.hitMarkScaleLegend', { scale: num(hitMarkScale, hitMarkScale < 10 ? 2 : 1) })}</span>
                {(['Hole', 'Splash', 'Gouge', 'Bullet', 'Scorch'] as const).map((l) => (
                  <span key={l}>
                    <span className="hit-look-chip">
                      <i className={`hit-look ${l.toLowerCase()}`} />
                    </span>
                    {t(`far.hitLook${l}`)}
                  </span>
                ))}
              </div>
              <div className="hit-mark-legend">
                <span className="hit-mark-legend-head">{t('far.hitLookRing')}</span>
                {OUTCOMES.map((o) => (
                  <span key={o} title={t(`vehicle.outcome.${o}Title`)}>
                    <i className={o === 'kill' ? 'hit-mark-swatch ring' : 'hit-mark-swatch'} style={{ background: swatch(OUTCOME_COLOURS[o]) }} />
                    {t(`vehicle.outcome.${o}`)}
                  </span>
                ))}
              </div>
            </>
          )}
          {!shotsPart && <Check label={t('far.aimLines')} checked={aimLines} onChange={(v) => patchTeam({ aimLines: v })} title={t('far.aimLinesTitle')} />}
          {aimLines && <div className="hint">{t('far.aimLinesLegend')}</div>}
        </>
      )}
    </>
  );
}

/**
 * The units sent out (a ship's squadrons and torpedoes) and what is dropped (bombs, rockets, depth charges), each
 * kind with how many are out now and its own switch: on or off on the figures, the GPU tracks and the weapons alike.
 * Shown only for data that has them.
 */
function UnitLegend() {
  const dataset = useStore((st) => st.dataset);
  const hidden = useStore((st) => st.team.unitsHidden);
  const patchTeam = useStore((st) => st.patchTeam);
  const session = useStore((st) => st.team.session);
  const now = usePlayhead(500);
  if (!dataset) return null;
  const match = matchOfSession(dataset, session);
  const drops = dropsOf(dataset);
  const groups = unitGroupsPresent(dataset, drops ? [...new Set(drops.map((k) => k.group))] : []);
  if (!groups.length) return null;
  const out = unitsOutAt(dataset, now, match);
  const falling = dropsFalling(drops, now, match);
  return (
    <div className="field">
      <div className="label">
        <span title={t('far.unitsTitle')}>{t('far.units')}</span>
      </div>
      {groups.map((g) => (
        <Check
          key={g}
          label={t(`far.unit.${g}`, { n: (out[g] ?? 0) + ((falling as Record<string, number>)[g] ?? 0) })}
          checked={!hidden.includes(g)}
          onChange={(v) => patchTeam({ unitsHidden: v ? hidden.filter((h) => h !== g) : [...hidden, g] })}
          title={t('far.unitsTitle')}
        />
      ))}
    </div>
  );
}

/** Fire and flooding apart from the hits: their colours (the damage overview's) and how many burn now over every unit. */
function FireLegend() {
  const dataset = useStore((st) => st.dataset);
  const session = useStore((st) => st.team.session);
  const now = usePlayhead(500);
  const n = dataset ? burningCount(firesSoon(dataset), now, matchOfSession(dataset, session)) : { fires: 0, floods: 0 };
  return (
    <div className="hit-mark-legend">
      <span title={t('far.fireLegendTitle')}>
        <i className="hit-mark-swatch" style={{ background: swatch(FIRE_LEGEND) }} />
        {t('far.fireLegend', { n: n.fires })}
      </span>
      <span title={t('far.floodLegendTitle')}>
        <i className="hit-mark-swatch" style={{ background: swatch(FLOOD_LEGEND) }} />
        {t('far.floodLegend', { n: n.floods })}
      </span>
    </div>
  );
}
