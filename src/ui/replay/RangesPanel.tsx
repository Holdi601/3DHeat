import { Check, Section, Segmented, Slider } from '../controls';
import { useStore } from '../../state/store';
import { useReplayStore } from '../../state/replayStore';
import { num, t } from '../../i18n';
import { useUnits } from '../../state/unitsStore';
import { formatLong } from '../../units/format';
import { WEAPON_CLASSES } from '../../ranges/catalog';
import { useRangeInfo } from '../../ranges/layer';
import type { RangeStyle, RangeUnits } from '../../ranges/settings';
import { DATA_RANGE_COLOURS, DATA_RANGE_KINDS, isConsumable, type DataRange } from '../../ranges/dataRanges';
import { unitsOf } from './units';
import { useOnOffValue } from '../sectionValue';
import { useShell } from '../shell/shellStore';
import { PartFold } from '../docks/PartMore';

const rgb = (c: [number, number, number]) => `rgb(${c.map((x) => Math.round(x * 255)).join(',')})`;

/**
 * The engagement ranges (`ranges/`): on or off, for whom, which kinds of
 * weapon and which bands, how they look, whether the line of sight cuts them;
 * a legend of the weapon colours and the shown units' weapons with their
 * ranges and where each figure comes from.
 */
export function RangesPanel() {
  const dataset = useStore((s) => s.dataset);
  const r = useReplayStore((s) => s.ranges);
  const info = useRangeInfo();
  const units = useUnits();
  const value = useOnOffValue(r.on);
  const docks = useShell((st) => st.layout === 'docks');
  if (!dataset) return null;
  const set = useReplayStore.getState().setRanges;
  const index = unitsOf(dataset);
  const len = (m: number) => formatLong(m, units, m < 10 ? 1 : 0);
  return (
    <Section title={t('ranges.title')} defaultOpen={false} right={value}>
      <Check label={t('ranges.on')} checked={r.on} onChange={(v) => set({ on: v })} title={t('ranges.onTitle')} />
      {r.on && info.data && <RecordedRanges index={index} />}
      {r.on && !info.data && (
        <>
          <div className="field" title={t('ranges.unitsTitle')}>
            <div className="label">
              <span>{t('ranges.units')}</span>
            </div>
            <Segmented<RangeUnits>
              value={r.units}
              options={(['selected', 'team', 'all'] as const).map((u) => ({ value: u, label: t(`ranges.units.${u}`) }))}
              onChange={(v) => set({ units: v })}
            />
          </div>
          {docks ? (
            <RangeTicks />
          ) : (
            <>
              <Check label={t('ranges.view')} checked={r.view} onChange={(v) => set({ view: v })} title={t('ranges.viewTitle')} />
              <Check label={t('ranges.sensors')} checked={r.sensors} onChange={(v) => set({ sensors: v })} title={t('ranges.sensorsTitle')} />
              <Check label={t('ranges.weapons')} checked={r.weapons} onChange={(v) => set({ weapons: v })} />
            </>
          )}
          {/* Folded in the new layout (DELTA4.md, 2). */}
          <PartFold on={docks} id="ranges">
            {r.view && (
              <Slider
                label={t('ranges.viewLength')}
                value={r.viewLength}
                min={0}
                max={20000}
                step={50}
                onChange={(v) => set({ viewLength: v })}
                format={(v) => (v > 0 ? len(v) : t('ranges.viewLengthAuto'))}
              />
            )}
            {r.weapons && (
            <div className="field">
              <div className="label">
                <span>{t('ranges.classes')}</span>
              </div>
              {WEAPON_CLASSES.map((c) => (
                <label key={c} className="check">
                  <input type="checkbox" checked={r.classes[c]} onChange={(e) => set({ classes: { ...r.classes, [c]: e.target.checked } })} />
                  {t(`ranges.class.${c}`)}
                </label>
              ))}
            </div>
            )}
            <div className="field">
              <div className="label">
                <span>{t('ranges.bands')}</span>
              </div>
              {(['max', 'opt', 'min'] as const).map((b) => (
                <Check key={b} label={t(`ranges.band.${b}`)} checked={r.bands[b]} onChange={(v) => set({ bands: { ...r.bands, [b]: v } })} />
              ))}
            </div>
            <div className="field" title={t('ranges.styleTitle')}>
              <div className="label">
                <span>{t('ranges.style')}</span>
              </div>
              <Segmented<RangeStyle>
                value={r.style}
                options={(['glass', 'lines', 'both'] as const).map((s) => ({ value: s, label: t(`ranges.style.${s}`) }))}
                onChange={(v) => set({ style: v })}
              />
            </div>
            <Slider label={t('ranges.opacity')} value={r.opacity} min={0.05} max={1} step={0.05} onChange={(v) => set({ opacity: v })} format={(v) => `${num(v * 100, 0)} %`} />
            <Check label={t('ranges.los')} checked={r.los} onChange={(v) => set({ los: v })} title={t('ranges.losTitle')} />
            <Check label={t('ranges.ground')} checked={r.ground} onChange={(v) => set({ ground: v })} title={t('ranges.groundTitle')} />
            <Slider label={t('ranges.maxUnits')} value={r.maxUnits} min={1} max={32} step={1} onChange={(v) => set({ maxUnits: v })} format={(v) => num(v, 0)} />
            <div className="hint">{t('ranges.legend')}</div>
            {info.reading && <div className="hint">{t('ranges.reading')}</div>}
            {!info.reading && <div className="hint">{info.game ? t('ranges.game', { game: info.game }) : t('ranges.gameNone')}</div>}
            {!info.units.length && <div className="hint">{r.units === 'all' ? t('ranges.none') : t('ranges.selectHint')}</div>}
            {info.units.slice(0, 8).map((u) => (
              <div key={u.person} className="field">
                <div className="label">
                  <span>{index.units[index.personUnit[u.person]]?.name ?? `#${u.person}`}</span>
                </div>
                {u.fov !== null && <div className="hint">{t('ranges.fovLine', { fov: num(u.fov, 0) })}</div>}
                {u.sensors.map((sn) => (
                  <div key={sn.id} className="hint" title={[sn.recorded ? t('ranges.recorded') : t(`ranges.src.${sn.src}`), sn.note, sn.source].filter(Boolean).join(' · ')}>
                    {t('ranges.sensorLine', { name: sn.name, range: len(sn.range), az: num(Math.abs(sn.az[1] - sn.az[0]), 0), el: num(Math.abs(sn.el[1] - sn.el[0]), 0) })}
                    {sn.recorded ? ` (${t('ranges.recorded')})` : sn.src === 'estimate' ? ' *' : ''}
                  </div>
                ))}
                {u.weapons.map((w, i) => (
                  <div
                    key={w.weapon.id}
                    className="hint"
                    title={[t(`ranges.from.${w.from}`), t(`ranges.src.${w.weapon.src}`), w.weapon.note, w.weapon.source, w.weapon.date].filter(Boolean).join(' · ')}
                    style={{ opacity: r.classes[w.weapon.cls] ? 1 : 0.45 }}
                  >
                    <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 2, marginRight: 6, background: rgb(u.colours[i] ?? [1, 1, 1]) }} />
                    {w.weapon.name}: {t('ranges.weaponLine', { min: len(w.weapon.min), opt: len(w.weapon.opt), max: len(w.weapon.max) })}
                    {w.weapon.src === 'estimate' ? ' *' : ''}
                  </div>
                ))}
              </div>
            ))}
            {info.units.length > 0 && <div className="hint">{t('ranges.estimateNote')}</div>}
            {r.sensors && info.units.some((u) => u.sensors.length) && <div className="hint">{t('ranges.sensorNote')}</div>}
          </PartFold>
        </>
      )}
    </Section>
  );
}

/** The new layout's everyday kinds of range as ticks beside each other. */
function RangeTicks() {
  const r = useReplayStore((s) => s.ranges);
  const set = useReplayStore.getState().setRanges;
  return (
    <div className="ticks" role="group" aria-label={t('ranges.title')} data-testid="ranges-everyday">
      <label className="tick">
        <input type="checkbox" checked={r.weapons} onChange={(e) => set({ weapons: e.target.checked })} />
        {t('ranges.weapons')}
      </label>
      <label className="tick" title={t('ranges.sensorsTitle')}>
        <input type="checkbox" checked={r.sensors} onChange={(e) => set({ sensors: e.target.checked })} />
        {t('ranges.sensors')}
      </label>
      <label className="tick" title={t('ranges.viewTitle')}>
        <input type="checkbox" checked={r.view} onChange={(e) => set({ view: e.target.checked })} />
        {t('ranges.view')}
      </label>
    </div>
  );
}

const swatch = (c: [number, number, number]) => <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 2, marginRight: 6, background: rgb(c) }} />;

/** A recorded range's name: its kind, a torpedo's ammo after it. */
function rangeLabel(x: DataRange): string {
  const name = t(`ranges.data.kind.${x.kind}`);
  const ammo = x.name.includes(':') ? x.name.slice(x.name.indexOf(':') + 1) : '';
  return ammo ? `${name} (${ammo})` : name;
}

/**
 * The ranges the replay gives each unit (`ranges/dataRanges.ts`): for which groups, which kinds (the legend: each
 * kind's colour), domes for the air ranges; the units drawn, of how many, and each one's ranges with where they come from.
 */
function RecordedRanges({ index }: { index: ReturnType<typeof unitsOf> }) {
  const r = useReplayStore((s) => s.ranges);
  const data = useRangeInfo((s) => s.data);
  const units = useUnits();
  if (!data) return null;
  const set = useReplayStore.getState().setRanges;
  const len = (m: number) => formatLong(m, units, m < 10 ? 1 : 0);
  const present = DATA_RANGE_KINDS.filter((k) => data.kinds.includes(k));
  return (
    <>
      <div className="field">
        <div className="label">
          <span>{t('ranges.data.groups')}</span>
        </div>
        {(['own', 'allies', 'enemies', 'picked'] as const).map((g) => (
          <Check key={g} label={t(`ranges.data.group.${g}`)} checked={r.groups[g]} onChange={(v) => set({ groups: { ...r.groups, [g]: v } })} />
        ))}
      </div>
      {!data.ownKnown && (r.groups.own || r.groups.allies || r.groups.enemies) && <div className="hint">{t('ranges.data.noOwn')}</div>}
      <div className="field">
        <div className="label">
          <span>{t('ranges.data.kinds')}</span>
        </div>
        {present.map((k) => (
          <label key={k} className="check">
            <input type="checkbox" checked={r.kinds[k]} onChange={(e) => set({ kinds: { ...r.kinds, [k]: e.target.checked } })} />
            {swatch(DATA_RANGE_COLOURS[k])}
            {t(`ranges.data.kind.${k}`)}
          </label>
        ))}
      </div>
      <Check label={t('ranges.data.domes')} checked={r.domes} onChange={(v) => set({ domes: v })} title={t('ranges.data.domesTitle')} />
      <Slider label={t('ranges.opacity')} value={r.opacity} min={0.05} max={1} step={0.05} onChange={(v) => set({ opacity: v })} format={(v) => `${num(v * 100, 0)} %`} />
      <Slider label={t('ranges.maxUnits')} value={r.maxUnits} min={1} max={32} step={1} onChange={(v) => set({ maxUnits: v })} format={(v) => num(v, 0)} />
      <div className="hint">{t('ranges.data.legend')}</div>
      {!data.total && <div className="hint">{t('ranges.data.none')}</div>}
      {data.total > data.units.length && <div className="hint">{t('ranges.data.count', { shown: num(data.units.length, 0), total: num(data.total, 0) })}</div>}
      {data.units.slice(0, 8).map((u) => (
        <div key={u.person} className="field">
          <div className="label">
            <span>{index.units[index.personUnit[u.person]]?.name ?? `#${u.person}`}</span>
          </div>
          {u.ranges.map(({ range: x, metres, on }) => (
            <div
              key={x.name}
              className="hint"
              title={[x.assumed && t('ranges.data.assumed', { why: x.assumed }), x.applied.length ? t('ranges.data.applied', { list: x.applied.join(', ') }) : '', x.source && t('ranges.data.source', { source: x.source })].filter(Boolean).join(' · ')}
              style={{ opacity: r.kinds[x.kind] && on ? 1 : 0.45 }}
            >
              {swatch(DATA_RANGE_COLOURS[x.kind])}
              {x.inner > 0 ? t('ranges.data.lineInner', { name: rangeLabel(x), inner: len(x.inner), value: len(metres) }) : t('ranges.data.line', { name: rangeLabel(x), value: len(metres) })}
              {x.assumed ? ' *' : ''}
              {isConsumable(x) ? ` (${on ? t('ranges.data.working') : t('ranges.data.whenUsed')})` : ''}
            </div>
          ))}
        </div>
      ))}
    </>
  );
}
