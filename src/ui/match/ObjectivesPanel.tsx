import { useMemo } from 'react';
import { int, t } from '../../i18n';
import { useStore } from '../../state/store';
import { useMatchStore } from '../../state/matchStore';
import { loadObjectiveFiles, useObjectivesStore } from '../../state/objectivesStore';
import { OBJECTIVE_LAYERS, modeFromName } from '../../match/objectives';
import { SOURCE_COLUMN } from '../../data/builder';
import { isOfMatch, matchesSteps, pickedMatches, type MatchSet } from '../../match/matches';
import { bestNamed } from '../../data/matchNames';
import { pickMatches } from '../../match/pick';
import { useSoon } from '../useSoon';
import type { GameMatch } from '../../match/wtMatch';
import { Check, Section } from '../controls';
import { SortControl } from '../sort/SortControl';
import { useSort, useSorted } from '../sort/useSort';
import { useEngine } from '../EngineContext';
import { teamMemberColor } from '../../render/colors';
import './objectives.css';
import { LevelLayoutPicker, useLevelHasLayouts } from './LevelLayoutPicker';
import { SpawnControls } from './SpawnControls';
import { useShell } from '../shell/shellStore';
import { PartFold } from '../docks/PartMore';

const swatch = (rgb: readonly number[]) => `rgb(${Math.round(rgb[0] * 255)},${Math.round(rgb[1] * 255)},${Math.round(rgb[2] * 255)})`;

/** Each loaded match's mode (`Conq1`, `Dom`) and its name, from its summary or else its file name. */
export function matchModes(set: MatchSet, games: GameMatch[]): { index: number; mode: string; name: string }[] {
  return set.entries.map((e) => {
    const g = bestNamed(games, (x) => x.match === e.id, (x) => isOfMatch(e, x.match, x.file));
    const mode = g?.mode || modeFromName(e.id) || modeFromName(e.file ?? '');
    return { index: e.index, mode, name: g?.modeName || mode };
  });
}

/**
 * The battles' objectives as the view shows them: capture zones, spawns,
 * airfields, areas and bombing targets, each shown or not, their labels; and,
 * with battles of several modes loaded, which mode's are shown.
 */
/** Whether anything loaded has objectives to show: a match's own, a many-match load's, or the level's. */
export function useObjectivesHeld(): boolean {
  const games = useMatchStore((s) => s.games.some((g) => !!g.objectives?.length));
  const lite = useObjectivesStore((s) => s.lite.some((l) => l.objectives.length > 0));
  const layout = useLevelHasLayouts();
  return games || lite || !!layout;
}

export function ObjectivesPanel() {
  const engine = useEngine();
  const dataset = useStore((s) => s.dataset);
  const filters = useStore((s) => s.filters);
  const session = useStore((s) => s.team.session);
  const mode = useStore((s) => s.mode);
  const games = useMatchStore((s) => s.games);
  const on = useObjectivesStore((s) => s.on);
  const layers = useObjectivesStore((s) => s.layers);
  const labels = useObjectivesStore((s) => s.labels);
  const allModes = useObjectivesStore((s) => s.allModes);
  const timelines = useObjectivesStore((s) => s.timelines);
  const error = useObjectivesStore((s) => s.error);
  // The new layout: the kinds as ticks, layout, spawns and mode folded under "More settings" (DELTA4.md, 2).
  const docks = useShell((s) => s.layout === 'docks');
  const store = useObjectivesStore.getState();
  // The matches' spans go through every row: between frames (`useSoon`), not in this render (48 ms on 4M rows).
  const set = useSoon(matchesSteps, dataset);
  const modes = useMemo(() => (set ? matchModes(set, games) : []), [set, games]);
  const lite = useObjectivesStore((s) => s.lite);
  // A many-match load's objectives come on their own (`objectivesLazy.ts`), without the match documents.
  const hasLayouts = useLevelHasLayouts();
  const any = games.some((g) => g.objectives && g.objectives.length) || lite.some((l) => l.objectives.length > 0) || hasLayouts;
  // The modes loaded, how many matches each.
  const byMode = useMemo(() => {
    const out = new Map<string, { mode: string; name: string; indices: number[] }>();
    for (const m of modes) {
      if (!m.mode) continue;
      const e = out.get(m.mode);
      if (e) e.indices.push(m.index);
      else out.set(m.mode, { mode: m.mode, name: m.name, indices: [m.index] });
    }
    return [...out.values()];
  }, [modes]);
  const modeSort = useSort<(typeof byMode)[number]>(
    'objectives.modes',
    [
      { id: 'name', label: t('ui.sort.name'), key: (e) => e.name },
      { id: 'count', label: t('ui.sort.count'), key: (e) => e.indices.length, kind: 'number' },
      { id: 'order', label: t('ui.sort.order'), key: null },
    ],
    'name',
  );
  const sortedModes = useSorted(byMode, modeSort);
  if (!dataset || !set || (!any && !modes.some((m) => m.mode))) return null;
  const picked = pickedMatches(set, filters, session);
  const pickedSet = picked === null ? null : new Set(picked);
  const modeOn = (indices: number[]) => !!pickedSet && indices.length === pickedSet.size && indices.every((i) => pickedSet.has(i));
  const replay = mode === 'team';
  // The heat filters by the file each row came from (named by its battle and mode): every battle of the mode at once.
  const fileAttr = dataset.attrs.find((a) => a.name === SOURCE_COLUMN && a.kind === 'category' && a.categories);
  const filesOf = (m: string | null) =>
    (fileAttr?.categories ?? [])
      .map((c, i) => ({ c, i }))
      .filter(({ c }) => c && (m === null || modeFromName(c) === m))
      .map(({ i }) => i);
  const fileFilter = filters.find((f) => f.kind === 'categories' && f.column === SOURCE_COLUMN);
  const byFile = !replay && !!fileAttr;
  const pickMode = (m: string | null, indices: number[] | null) => {
    if (!byFile) return pick(indices);
    const s = useStore.getState();
    const rest = s.filters.filter((f) => !(f.kind === 'categories' && f.column === SOURCE_COLUMN));
    s.setFilters(m === null ? rest : [...rest, { kind: 'categories', column: SOURCE_COLUMN, allowed: filesOf(m) }]);
    if (indices) pick(null);
  };
  const modeIsOn = (m: string, indices: number[]) => {
    if (!byFile) return modeOn(indices);
    if (!fileFilter || fileFilter.kind !== 'categories') return false;
    const want = filesOf(m);
    return want.length === fileFilter.allowed.length && want.every((i) => fileFilter.allowed.includes(i));
  };
  const pick = (indices: number[] | null) => {
    // The replay plays one match: the mode's biggest.
    const chosen =
      replay && indices
        ? [indices.reduce((a, b) => ((set.entries.find((e) => e.index === b)?.rows ?? 0) > (set.entries.find((e) => e.index === a)?.rows ?? 0) ? b : a))]
        : indices;
    const b = pickMatches(dataset, chosen);
    if (b && engine) {
      const r = 0.5 * Math.hypot(b.maxX - b.minX, b.maxY - b.minY, b.maxZ - b.minZ);
      engine.frameAround((b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, (b.minZ + b.maxZ) / 2, Math.max(r, 1));
    }
  };
  const withTimeline = [...games, ...lite].filter((g) => g.objectives?.length && (timelines[g.match] || (g.file && timelines[g.file]))).length;
  return (
    <Section title={t('objectives.title')} defaultOpen right={<span className="count">{any ? '' : '—'}</span>}>
      {any ? (
        <>
          <Check label={t('objectives.show')} checked={on} onChange={(v) => store.setOn(v)} title={t('objectives.showTitle')} />
          {on && docks && (
            <div className="ticks" role="group" aria-label={t('objectives.title')} data-testid="objectives-everyday">
              {OBJECTIVE_LAYERS.map((l) => (
                <label key={l} className="tick" title={t(`objectives.layer.${l}Title`)}>
                  <input type="checkbox" checked={layers[l]} onChange={(e) => store.setLayer(l, e.target.checked)} />
                  {t(`objectives.layer.${l}`)}
                </label>
              ))}
              <label className="tick" title={t('objectives.labelsTitle')}>
                <input type="checkbox" checked={labels} onChange={(e) => store.setLabels(e.target.checked)} />
                {t('objectives.labels')}
              </label>
            </div>
          )}
          {!docks && <LevelLayoutPicker />}
          {on && !docks && <SpawnControls />}
          {on && !docks && (
            <div className="chips">
              {OBJECTIVE_LAYERS.map((l) => (
                <button
                  key={l}
                  className={`chip${layers[l] ? ' on' : ''}`}
                  onClick={() => store.setLayer(l, !layers[l])}
                  title={t(`objectives.layer.${l}Title`)}
                >
                  {t(`objectives.layer.${l}`)}
                </button>
              ))}
              <button className={`chip${labels ? ' on' : ''}`} onClick={() => store.setLabels(!labels)} title={t('objectives.labelsTitle')}>
                {t('objectives.labels')}
              </button>
            </div>
          )}
          {on && layers.zones && (
            // What the colours say: a zone in its owner's, grey nobody's, its ring filling in the capturing side's.
            <div className="objective-legend">
              {dataset.teamLabels.slice(0, 4).map((label, i) => (
                <span key={label} className="objective-legend-item">
                  <i className="objective-legend-zone" style={{ background: swatch(teamMemberColor(i, 0, 1)) }} />
                  {/^\d+$/.test(label) ? t('replay.team', { n: Number(label) }) : label}
                </span>
              ))}
              <span className="objective-legend-item">
                <i className="objective-legend-zone" style={{ background: swatch([0.86, 0.86, 0.82]) }} />
                {t('objectives.legend.neutral')}
              </span>
              <span className="objective-legend-item">
                <i className="objective-legend-zone capturing" />
                {t('objectives.legend.capturing')}
              </span>
            </div>
          )}
          {withTimeline === 0 && (
            <div className="hint">
              {t('objectives.noProgress')}{' '}
              <label className="link">
                {t('objectives.loadProgress')}
                <input
                  type="file"
                  multiple
                  accept=".parquet,.3dheat"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const files = Array.from(e.target.files ?? []);
                    e.target.value = '';
                    void loadObjectiveFiles(files);
                  }}
                />
              </label>
            </div>
          )}
          {error && <pre className="hint race-error">{error}</pre>}
        </>
      ) : (
        <div className="hint">{t('objectives.none')}</div>
      )}
      <PartFold on={docks} id="objectives">
        {docks && any && <LevelLayoutPicker />}
        {docks && any && on && <SpawnControls />}
        {byMode.length > 1 && (
          <div className="field">
            {any && on && (
              // Battles of several modes shown at once draw no objectives (`objectivesOfOneMode`) unless asked.
              <Check label={t('objectives.allModes')} checked={allModes} onChange={(v) => store.setAllModes(v)} title={t('objectives.allModesTitle')} />
            )}
            <div className="label">
              <span>{t('objectives.mode')}</span>
            </div>
            <SortControl sort={modeSort} />
            <div className="chips">
              {!replay && (
                <button
                  className={`chip${(byFile ? !fileFilter : picked === null) ? ' on' : ''}`}
                  onClick={() => pickMode(null, null)}
                  title={t('objectives.modeAllTitle')}
                >
                  {t('objectives.modeAll')} <span className="dim">{int(set.entries.length)}</span>
                </button>
              )}
              {sortedModes.map(({ mode: m, ...e }) => (
                <button
                  key={m}
                  className={`chip${modeIsOn(m, e.indices) ? ' on' : ''}`}
                  onClick={() => pickMode(m, e.indices)}
                  title={t('objectives.modeTitle', { mode: e.name })}
                >
                  {e.name} <span className="dim">{int(e.indices.length)}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </PartFold>
    </Section>
  );
}
