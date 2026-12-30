import { useMemo, useState } from 'react';
import { Check, Section, Segmented, Slider } from '../controls';
import { TrackGraph } from './TrackGraph';
import { useStore } from '../../state/store';
import { FOLLOW_MODES, LABEL_CATEGORIES, labelFieldsFor, useReplayStore, type FollowMode, type LabelCategory } from '../../state/replayStore';
import { dropLinesOn, unitsPerMetre } from './replayData';
import { roofsCanOpen } from '../../render/openRoofs';
import { datasetFields, inFieldOrder } from './fields';
import { FieldPicker } from './FieldPicker';
import { personAt, vehicleOf, unitsSteps } from './units';
import { useSoon } from '../useSoon';
import { rowsOf } from '../../state/lineage';
import { UnitList } from './UnitList';
import { lookTargets } from './pair';
import { EventList } from './EventList';
import { BookmarkPanel } from './BookmarkPanel';
import { DisplayPanel, SmallMapPanel } from './DisplayPanel';
import { RangesPanel } from './RangesPanel';
import { ShotsPanel } from './ShotsPanel';
import { TacticalLookPanel } from './TacticalLookPanel';
import { StatsPanel } from './StatsPanel';
import { ToolsPanels } from './ToolsPanel';
import { int, num, t } from '../../i18n';
import { More } from '../shell/Shell';
import { Dialog } from '../shell/kit';
import { useShell } from '../shell/shellStore';
import { AbilitiesPanel } from '../docks/AbilityParts';
import { HeaderValue } from '../sectionValue';
import type { Dataset } from '../../state/types';
import { postureColumns, postureHeld } from '../../figures/personMotion';
import { usePlayhead, useRowsDataset } from './hooks';
import './replay.css';
import { Staged } from '../Staged';
import { UnitsSettings } from '../UnitsPicker';
import { FigureControls } from '../panels/FigureControls';
import { ObjectivesPanel } from '../match/ObjectivesPanel';
import { applyBuildings } from './buildings';

/**
 * The match replay's sidebar: the camera on a unit, the units, the events,
 * bookmarks, the tactical display, statistics, and the labels.
 */
export function ReplayPanel() {
  // One panel a frame as the tab opens (`Staged`): built in one, they held a frame for a fifth of a second.
  return (
    <Staged>
      <FigurePanel />
      <ObjectivesPanel />
      <CameraPanel />
      <UnitList />
      <EventList />
      <BookmarkPanel />
      <TacticalLookPanel />
      <ShotsPanel />
      <DisplayPanel />
      <SmallMapPanel />
      <RangesPanel />
      <StatsPanel />
      <ToolsPanels />
      <LabelPanel />
      <PeoplePanel />
      <AbilitiesPanel />
    </Staged>
  );
}

/**
 * The figures as the replay draws them, right where it is played: figures
 * or boxes, their size, the smallest they get on screen (the team panel's
 * settings, shared), and the level's painted buildings solid or see-through.
 */
function FigurePanel() {
  const dataset = useStore((s) => s.dataset);
  const buildings = useReplayStore((s) => s.buildings);
  const painted = useStore((s) => s.level?.kind === 'model' && s.level.structureColours === true);
  const roofs = useReplayStore((s) => s.roofs);
  const rooms = useStore((s) => !!s.dataset && roofsCanOpen(s.level, s.dataset, unitsPerMetre(s.dataset)));
  if (!dataset) return null;
  return (
    <Section title={t('units.figures.title')} defaultOpen>
      <FigureControls />
      {painted && (
        <div className="field">
          <div className="label">
            <span>{t('units.buildings.title')}</span>
          </div>
          <Segmented<'solid' | 'seeThrough'>
            value={buildings}
            options={[
              { value: 'solid', label: t('units.buildings.solid'), title: t('units.buildings.solidTitle') },
              { value: 'seeThrough', label: t('units.buildings.seeThrough'), title: t('units.buildings.seeThroughTitle') },
            ]}
            onChange={(v) => {
              useReplayStore.getState().patchSaved({ buildings: v });
              applyBuildings(v === 'solid');
            }}
          />
        </div>
      )}
      {rooms && (
        <div className="field">
          <div className="label">
            <span>{t('units.roofs.title')}</span>
          </div>
          <Segmented<'open' | 'closed'>
            value={roofs}
            options={[
              { value: 'open', label: t('units.roofs.open'), title: t('units.roofs.openTitle') },
              { value: 'closed', label: t('units.roofs.closed'), title: t('units.roofs.closedTitle') },
            ]}
            onChange={(v) => useReplayStore.getState().patchSaved({ roofs: v })}
          />
        </div>
      )}
    </Section>
  );
}

/** Views that sit some distance from the unit, where the distance slider means something. */
export const DISTANT: FollowMode[] = ['chase', 'orbit', 'fixed', 'target', 'satellite'];
/** Views that need a second unit. */
export const NEEDS_TARGET: FollowMode[] = ['padlock', 'target'];

/** Following a unit: which view, how far, the target, the measured pair and the chart of the unit. */
function CameraPanel() {
  const dataset = useStore((s) => s.dataset);
  const follow = useReplayStore((s) => s.follow);
  const followUnit = useReplayStore((s) => s.followUnit);
  const selected = useReplayStore((s) => s.selected);
  const followMode = useReplayStore((s) => s.followMode);
  const followDistance = useReplayStore((s) => s.followDistance);
  const target = useReplayStore((s) => s.target);
  const pair = useReplayStore((s) => s.pair);
  const pairFrom = useReplayStore((s) => s.pairFrom);
  const dropLines = useReplayStore((s) => s.dropLines);
  const hud = useReplayStore((s) => s.hud);
  const now = usePlayhead(1000);
  const r = useReplayStore.getState;
  const index = useSoon(unitsSteps, dataset ? rowsOf(dataset) : null) ?? null;
  if (!dataset || !index) return null;
  const nameOf = (person: number) => index.units[index.personUnit[person]]?.name ?? String(person);
  // The chart is of the followed unit, else the selected one.
  const chartUnit = index.byKey.get(followUnit ?? selected ?? '') ?? null;
  const chartPerson = follow ?? (chartUnit ? personAt(chartUnit, now) : null);
  const setMode = (v: FollowMode) => {
    r().patchSaved({ followMode: v });
    // From straight above a chase distance shows a few metres of ground: start higher.
    if (v === 'satellite' && r().followDistance < 1500) r().setFollowDistance(3000);
    // The measured pair names a target when none is set.
    if (NEEDS_TARGET.includes(v) && !r().target && pair && follow !== null) {
      const other = pair[0] === follow ? pair[1] : pair[1] === follow ? pair[0] : null;
      const u = other !== null ? index.units[index.personUnit[other]] : undefined;
      if (u) r().setTarget(u.key);
    }
  };
  // Targets: everyone but the followed unit, weapons only while they fly.
  const targets = lookTargets(index, followUnit, now);

  return (
    <Section title={t('replay.title')} defaultOpen>
      {follow === null ? (
        <div className="hint">{t('replay.hint')}</div>
      ) : (
        <>
          <div className="hint">
            {t('replay.following', { name: nameOf(follow) })}{' '}
            <button onClick={() => r().stopFollow()}>{t('replay.stop')}</button>
          </div>
          <Segmented<FollowMode>
            value={followMode}
            options={FOLLOW_MODES.map((m) => ({ value: m, label: t(`replay.follow.${m}`), title: t(`replay.follow.${m}Title`) }))}
            onChange={setMode}
          />
          {DISTANT.includes(followMode) && (
            <Slider
              label={t('replay.followDistance')}
              value={followDistance}
              min={2}
              max={20000}
              logarithmic
              onChange={(v) => r().setFollowDistance(v)}
              format={(v) => (v >= 1000 ? t('replay.km', { v: num(v / 1000, 1) }) : t('replay.m', { v: num(v, 0) }))}
            />
          )}
          {NEEDS_TARGET.includes(followMode) && (
            <div className="field">
              <div className="label">
                <span>{t('replay.target.label')}</span>
                {target && (
                  <button className="small link" onClick={() => r().swapTarget()} title={t('replay.target.swapTitle')}>
                    {t('replay.target.swap')}
                  </button>
                )}
              </div>
              <select value={target ?? ''} onChange={(e) => r().setTarget(e.target.value || null)}>
                <option value="">{t('replay.target.none')}</option>
                {targets.map((u) => (
                  <option key={u.key} value={u.key}>
                    {u.name}
                    {((v) => (v && !u.name.startsWith(v) ? ` · ${v}` : ''))(vehicleOf(u, personAt(u, now)))}
                  </option>
                ))}
              </select>
              {!target && <div className="hint">{t('replay.target.hint')}</div>}
            </div>
          )}
          {(followMode === 'cockpit' || followMode === 'padlock') && <Check label={t('replay.hud.show')} checked={hud} onChange={(v) => r().patchSaved({ hud: v })} title={t('replay.hud.showTitle')} />}
          {(followMode === 'cockpit' || followMode === 'fixed' || followMode === 'satellite') && (
            <button className="small" onClick={() => r().resetView()}>
              {t('replay.follow.reset')}
            </button>
          )}
          <div className="hint">{t(`replay.follow.${followMode}Keys`)}</div>
        </>
      )}
      {chartPerson !== null && <TrackGraph person={chartPerson} />}
      {(pair || pairFrom !== null) && (
        <div className="hint">
          {pair ? t('replay.pair', { from: nameOf(pair[0]), to: nameOf(pair[1]) }) : t('replay.pairFrom', { from: nameOf(pairFrom!) })}{' '}
          <button onClick={() => r().clearPair()}>{t('replay.clear')}</button>
        </div>
      )}
      <Check label={t('replay.dropLines')} checked={dropLinesOn(dataset, dropLines)} onChange={(v) => r().setDropLines(v)} title={t('replay.dropLinesTitle')} />
    </Section>
  );
}

/** What the labels over the units say, and how: for every unit, and by rules for each kind of object. */
function LabelPanel() {
  // Its rows only: the ground fit's new heights change no label field.
  const dataset = useRowsDataset();
  const labels = useReplayStore((s) => s.labels);
  const declutter = useReplayStore((s) => s.declutter);
  const labelFields = useReplayStore((s) => s.labelFields);
  const [valuesOpen, setValuesOpen] = useState(false);
  const docks = useShell((st) => st.layout === 'docks');
  const fields = useMemo(() => (dataset ? datasetFields(dataset) : []), [dataset]);
  const r = useReplayStore.getState;
  if (!dataset) return null;
  // The new layout: the switch, four everyday values and the size; every value in a window; the rest folded. Units are set in Settings.
  if (docks)
    return (
      <Section title={t('replay.labels.title')} right={<HeaderValue text={labels ? everydayValues(labelFieldsFor(dataset, labelFields)).map((f) => t(`replay.field.${f}`)).join(', ') || t('docks.value.on') : t('docks.value.off')} />}>
        <Check label={t('replay.labels.show')} checked={labels} onChange={(v) => r().patchSaved({ labels: v })} />
        <EverydayValues fields={fields} chosen={labelFieldsFor(dataset, labelFields)} />
        <button type="button" className="small" data-usage="labels:values" data-testid="labels-values" onClick={() => setValuesOpen(true)}>
          {t('docks.labels.values', { count: int(fields.length) })}
        </button>
        <LabelSize />
        <More id="labels">
          <Check label={t('replay.labels.declutter')} checked={declutter} onChange={(v) => r().patchSaved({ declutter: v })} title={t('replay.labels.declutterTitle')} />
          <LabelSubtitles />
          <button type="button" className="small link" data-usage="labels:units" onClick={() => useShell.getState().setSettings(true)}>
            {t('docks.labels.units')}
          </button>
        </More>
        {valuesOpen && (
          <Dialog title={t('docks.labels.valuesTitle')} onClose={() => setValuesOpen(false)} wide>
            <LabelValues dataset={dataset} fields={fields} />
          </Dialog>
        )}
      </Section>
    );
  return (
    <Section title={t('replay.labels.title')}>
      <Check label={t('replay.labels.show')} checked={labels} onChange={(v) => r().patchSaved({ labels: v })} />
      <Check label={t('replay.labels.declutter')} checked={declutter} onChange={(v) => r().patchSaved({ declutter: v })} title={t('replay.labels.declutterTitle')} />
      <div className="hint">{t('units.inLabels')}</div>
      <UnitsSettings />
      <LabelSize />
      <LabelSubtitles />
      <LabelValues dataset={dataset} fields={fields} />
    </Section>
  );
}

/** The labels' size: drawn in place in both layouts, so the list of every control finds it. */
function LabelSize() {
  const labelScale = useReplayStore((s) => s.labelScale);
  return <Slider label={t('replay.labels.scale')} value={labelScale} min={0.6} max={2.5} step={0.05} onChange={(v) => useReplayStore.getState().patchSaved({ labelScale: v })} format={(v) => `${num(v * 100, 0)}%`} />;
}

/** Subtitles of what is said, under the view. */
function LabelSubtitles() {
  const subtitles = useReplayStore((s) => s.subtitles);
  return <Check label={t('replay.labels.subtitles')} checked={subtitles} onChange={(v) => useReplayStore.getState().patchSaved({ subtitles: v })} title={t('replay.labels.subtitlesTitle')} />;
}

/** Every value a label can say, for every unit or by rules for each kind of object: in its window in the new layout. */
function LabelValues({ dataset, fields }: { dataset: Dataset; fields: string[] }) {
  const labelFields = useReplayStore((s) => s.labelFields);
  const rules = useReplayStore((s) => s.labelRules);
  const [tab, setTab] = useState<'all' | LabelCategory>('all');
  const r = useReplayStore.getState;
  const rule = tab === 'all' ? null : rules[tab];
  return (
    <>
      <div className="hint">{t('replay.labels.rulesHint')}</div>
      <Segmented<'all' | LabelCategory>
        value={tab}
        options={[{ value: 'all' as const, label: t('replay.labels.cat.all') }, ...LABEL_CATEGORIES.map((c) => ({ value: c, label: t(`replay.labels.cat.${c}`), title: t(`replay.labels.cat.${c}Title`) }))]}
        onChange={setTab}
      />
      {rule === null ? (
        <>
          <div className="hint">{t('replay.labels.fieldsHint')}</div>
          <FieldPicker available={fields} chosen={labelFieldsFor(dataset, labelFields)} onChange={(next) => r().patchSaved({ labelFields: inFieldOrder(next) })} />
          <button className="small link" onClick={() => r().patchSaved({ labelFields: null })}>
            {t('replay.labels.reset')}
          </button>
        </>
      ) : (
        <>
          <Check label={t('replay.labels.ruleShow')} checked={rule.show} onChange={(v) => r().setRule(tab as LabelCategory, { show: v })} title={t('replay.labels.ruleShowTitle')} />
          <div className="field">
            <div className="label">
              <span>{t('replay.labels.priority')}</span>
            </div>
            <select value={rule.priority} onChange={(e) => r().setRule(tab as LabelCategory, { priority: Number(e.target.value) })} title={t('replay.labels.priorityTitle')}>
              {[5, 4, 3, 2, 1].map((p) => (
                <option key={p} value={p}>
                  {t(`replay.labels.priority${p}`)}
                </option>
              ))}
            </select>
          </div>
          <Check
            label={t('replay.labels.ownFields')}
            checked={rule.fields !== null}
            onChange={(v) => r().setRule(tab as LabelCategory, { fields: v ? labelFieldsFor(dataset, labelFields) : null })}
            title={t('replay.labels.ownFieldsTitle')}
          />
          {rule.fields !== null && <FieldPicker available={fields} chosen={rule.fields} onChange={(next) => r().setRule(tab as LabelCategory, { fields: inFieldOrder(next) })} />}
        </>
      )}
    </>
  );
}

/** The values most labels want, as ticks beside each other: those the data has. */
const EVERYDAY: readonly string[] = ['name', 'stance', 'vehicle', 'health', 'gs', 'tas'];

/** The everyday values the data has; one speed: over the ground where the data has it, else through the air. */
// People: their stance in the place of a vehicle (DELTA4.md, 6).
export const everydayValues = (fields: readonly string[]): string[] => EVERYDAY.filter((f) => fields.includes(f) && !(f === 'tas' && fields.includes('gs')) && !(f === 'vehicle' && fields.includes('stance')));

function EverydayValues({ fields, chosen }: { fields: string[]; chosen: string[] }) {
  const offered = everydayValues(fields);
  if (!offered.length) return null;
  const set = (id: string, on: boolean) => useReplayStore.getState().patchSaved({ labelFields: inFieldOrder(on ? [...chosen, id] : chosen.filter((x) => x !== id)) });
  return (
    <div className="ticks" role="group" aria-label={t('docks.labels.say')} data-testid="labels-everyday">
      {offered.map((f) => (
        <label key={f} className="tick">
          <input type="checkbox" checked={chosen.includes(f)} onChange={(e) => set(f, e.target.checked)} />
          {t(`replay.field.${f}`)}
        </label>
      ))}
    </div>
  );
}

/** The new layout's "People and stances": what this recording says of how its people hold themselves, and what not. */
function PeoplePanel() {
  const dataset = useRowsDataset();
  const docks = useShell((st) => st.layout === 'docks');
  const held = useMemo(() => (dataset ? postureHeld(postureColumns(dataset)) : null), [dataset]);
  if (!docks || !held?.held.length) return null;
  const words = (list: readonly string[]) => list.map((w) => t(`docks.stance.${w}`)).join(' · ');
  return (
    <Section title={t('docks.people.title')} right={<HeaderValue text={words(held.held)} />}>
      <div className="hint" data-testid="people-held">
        {t('docks.people.held', { held: words(held.held) })}
        {held.missing.length > 0 && ` ${t('docks.people.missing', { missing: words(held.missing) })}`}
      </div>
    </Section>
  );
}

/** A part's value on its header, so a folded part says how it is set (the new layout). */
export { HeaderValue };
