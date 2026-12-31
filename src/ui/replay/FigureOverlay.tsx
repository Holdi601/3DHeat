import { playbackDriver } from '../../state/playbackDriver';
import { useEffect, useMemo, useState } from 'react';
import { useStore } from '../../state/store';
import { useReplayStore } from '../../state/replayStore';
import { useRaceStore } from '../../state/raceStore';
import type { Dataset, FilterSpec } from '../../state/types';
import { groupsWithSteps, isOverlay, overlayGroupsKnown, overlayGroups, type OverlayColour, type OverlayGroup, type OverlayGroups } from '../../match/overlay';
import { buildOverlayAsync, overlayGroupsAsync, runStepsAsync, type OverlayNote } from '../../match/overlayBuild';
import { toast } from '../shell/kit';
import { useMatchStore } from '../../state/matchStore';
import type { MatchDoc } from '../../match/matchDoc';
import type { GameMatch } from '../../match/wtMatch';
import { beginsWithName, bestNamed } from '../../data/matchNames';
import { int, t, useLang } from '../../i18n';
import { Check, Section, Segmented } from '../controls';
import { SortControl } from '../sort/SortControl';
import { useSort, useSorted } from '../sort/useSort';
import { prepareUnits, sortUnits, unitsOf } from './units';
import { leanOverlayOf } from '../../overlay/lean/load';

/** The loaded dataset while the overlay stands in for it, and the filters it had. */
let original: { d: Dataset; filters: FilterSpec[] } | null = null;
/** The last overlay built: of which loaded dataset, by which options (`key`). */
let built: { key: string; base: Dataset; d: Dataset | null } | null = null;
/** The build under way (`buildOverlayAsync`), stopped when it is no longer wanted. */
let building: { key: string; base: Dataset; stop: AbortController } | null = null;

/**
 * Gives the core's rows of an overlay the app's core built (`match/overlayCore.ts`) back once it is
 * no longer the last one built and nothing shows it.
 */
function letGo(d: Dataset | null | undefined): void {
  const n = d?.native;
  if (!d || !n || !isOverlay(d) || built?.d === d) return;
  const close = () =>
    void Promise.all([import('../../data/native/build'), import('../../data/native/core')]).then(async ([b, c]) => b.closeNative(await c.coreEndpoint(), n.handle));
  if (useStore.getState().dataset !== d) return close();
  const unsub = useStore.subscribe((s) => {
    if (s.dataset === d) return;
    unsub();
    close();
  });
}

/** Replaces the last overlay built, giving the one before back. */
function setBuilt(next: typeof built): void {
  const old = built?.d;
  built = next;
  if (old && old !== next?.d) letGo(old);
}

/** The dataset loaded, not the overlay standing in for it. */
export function loadedDataset(): Dataset | null {
  const d = useStore.getState().dataset;
  return isOverlay(d) && original ? original.d : d;
}

/** Stops the build under way, if any. */
function stopBuilding(): void {
  if (!building) return;
  building.stop.abort();
  building = null;
  useReplayStore.setState({ overlayBuild: null });
}

/**
 * Puts the overlay in for the loaded dataset, or the loaded one back, as the view and the options
 * say now; starts a build of the overlay where none is ready (the loaded one stays meanwhile).
 */
export function applyOverlay(): void {
  const s = useStore.getState();
  const dataset = s.dataset;
  const on = useRaceStore.getState().tab === 'heat' && s.mode === 'team';
  const overlay = useReplayStore.getState().overlay;
  // Something else was loaded meanwhile: it is the data now.
  if (!isOverlay(dataset) && original && dataset !== original.d) {
    original = null;
    setBuilt(null);
  }
  const base = isOverlay(dataset) ? original?.d ?? null : dataset;
  if (!on || !base) {
    stopBuilding();
    if (isOverlay(dataset) && original) {
      const back = original;
      original = null;
      useStore.setState({ dataset: back.d, filters: back.filters });
    }
    return;
  }
  const key = JSON.stringify(overlay);
  if (!built || built.key !== key || built.base !== base) {
    if (building && building.key === key && building.base === base) return;
    stopBuilding();
    // One player's: their tracks.
    const only = overlay.only ? (unitsOf(base).byKey.get(overlay.only)?.persons ?? []) : null;
    const stop = new AbortController();
    const job = { key, base, stop };
    building = job;
    // Built in steps and sorted in a worker (in the app: by the core, `match/overlayCore.ts`): the page and the view
    // go on meanwhile (capacity benchmark 2026-12-13).
    buildOverlayAsync(base, { ...overlay, only }, { signal: stop.signal, onProgress: (p) => building === job && useReplayStore.setState({ overlayBuild: p }), onNote: sayOverlayNote })
      .then(async (d) => {
        // No longer wanted: an overlay the core holds goes back (`letGo`).
        if (building !== job) return letGo(d);
        // Its unit index worked out in steps as well, before it is shown: the panels that show the units
        // (the timeline's marks) would otherwise work it out whole in their first render (206 ms at 20 million rows).
        if (d) await prepareUnits(d);
        if (building !== job) return letGo(d);
        building = null;
        setBuilt({ key, base, d });
        useReplayStore.setState({ overlayBuild: null });
        applyOverlay();
      })
      .catch((e: unknown) => {
        if (building !== job) return;
        building = null;
        setBuilt({ key, base, d: null });
        useReplayStore.setState({ overlayBuild: null });
        console.warn('figure overlay', e);
      });
    return;
  }
  const next = built.d ?? base;
  if (next === dataset) return;
  if (!isOverlay(dataset)) original = { d: base, filters: s.filters };
  useStore.setState({ dataset: next, filters: next === base && original ? original.filters : [], team: { ...s.team, session: next === base ? s.team.session : -1 } });
  // From the start; in a session playing from its shared clock the clock says where (no hop to the start and back).
  if (next !== base && !(playbackDriver.session && s.timeline.playing)) s.seek(next.timeRange[0]);
}

/**
 * The figure overlay, as the heatmap tab's figure mode: while that mode is on,
 * the overlay of the picked groups stands in for the loaded dataset (its
 * filters put aside, as its columns are numbered anew); anywhere else the
 * loaded one is back, filters and all. A new load ends it.
 */
export function useFigureOverlay(): void {
  const tab = useRaceStore((s) => s.tab);
  const mode = useStore((s) => s.mode);
  const dataset = useStore((s) => s.dataset);
  const overlay = useReplayStore((s) => s.overlay);
  useEffect(() => applyOverlay(), [tab, mode, dataset, overlay]);
}

/** Said when the overlay is not built where it should be, or not with every position: in plain words, with its numbers. */
export function overlayNoteText(n: OverlayNote): string {
  const gb = Math.round(n.bytes / 1e8) / 10;
  const parts = [];
  if (n.why) parts.push(t('replay.overlay.onPage', { why: n.why, rows: int(n.rows) }));
  if (n.step > 1) parts.push(t('replay.overlay.thinned', { gb, step: int(n.step) }));
  return parts.join(' ');
}

function sayOverlayNote(n: OverlayNote): void {
  toast(overlayNoteText(n), n.why ? 'bad' : 'info', 15_000, 'overlay-note');
}

/** The figure overlay's build, over the view while it runs: what it does and how far it is. */
export function OverlayBuildStatus() {
  useLang();
  const p = useReplayStore((s) => s.overlayBuild);
  if (!p) return null;
  const percent = p.total > 0 ? Math.min(100, Math.round((100 * p.done) / p.total)) : 0;
  return (
    <div className="auto-level overlay-build-status" data-testid="overlay-build" role="status">
      {t(p.stage === 'rows' ? 'replay.overlay.buildRows' : 'replay.overlay.buildSort', { percent: int(percent) })}{' '}
      <progress max={100} value={percent} style={{ width: 120, verticalAlign: 'middle' }} />
    </div>
  );
}

const NO_GROUPS: OverlayGroup[] = [];

/** `overlayGroups(base)`, worked out in steps where it is not known yet: undefined meanwhile. */
function useOverlayGroups(base: Dataset | null): OverlayGroups | null | undefined {
  const [, bump] = useState(0);
  const known = !base || overlayGroupsKnown(base);
  useEffect(() => {
    if (!base || overlayGroupsKnown(base)) return;
    let live = true;
    void overlayGroupsAsync(base).then(() => live && bump((x) => x + 1));
    return () => {
      live = false;
    };
  }, [base]);
  return !base ? null : known ? overlayGroups(base) : undefined;
}

/** A round's or match's name, from the summaries loaded; else its id. */
function groupName(id: string, games: GameMatch[], docs: MatchDoc[]): string {
  const g = bestNamed(games, (x) => x.match === id, (x) => beginsWithName(id, x.match));
  if (g) return `${g.map} · ${g.started.replace('T', ' ').replace(/\+.*$/, '')}`;
  const round = /^(.*) #(\d+)$/.exec(id);
  const doc = docs.find((x) => x.match === (round ? round[1] : id));
  if (doc && round) return t('replay.overlay.round', { match: doc.teams.join(' – '), round: Number(round[2]) });
  return id;
}

/**
 * What the figure overlay lays over each other: which rounds or matches,
 * coloured by team or by round, perhaps only those one player took part in;
 * its labels and event markers, off unless asked.
 */
export function OverlayPanel() {
  const dataset = useStore((s) => s.dataset);
  const overlay = useReplayStore((s) => s.overlay);
  const labels = useReplayStore((s) => s.overlayLabels);
  const markers = useReplayStore((s) => s.overlayMarkers);
  const games = useMatchStore((s) => s.games);
  const docs = useMatchStore((s) => s.docs);
  const base = useMemo(() => (dataset ? loadedDataset() : null), [dataset]);
  const groups = useOverlayGroups(base);
  const players = useMemo(() => (base ? sortUnits(unitsOf(base).units.filter((u) => u.kind === 'player')) : []), [base]);
  // The groups the one player is in, when one is picked (a pass over the rows, in steps).
  const [mine, setMine] = useState<{ base: Dataset; only: string; groups: Set<number> } | null>(null);
  useEffect(() => {
    if (!base || !groups || !overlay.only) return;
    const u = unitsOf(base).byKey.get(overlay.only);
    const only = overlay.only;
    let live = true;
    void runStepsAsync(groupsWithSteps(base, groups, u?.persons ?? [])).then((g) => live && setMine({ base, only, groups: g }));
    return () => {
      live = false;
    };
  }, [base, groups, overlay.only]);
  const mineNow = mine && mine.base === base && mine.only === overlay.only ? mine.groups : null;
  const sort = useSort<OverlayGroup>(
    'replay.overlay',
    [
      { id: 'order', label: t('ui.sort.order'), key: null },
      { id: 'name', label: t('ui.sort.name'), key: (g) => groupName(g.id, games, docs) },
      { id: 'time', label: t('ui.sort.time'), key: (g) => g.start, kind: 'number', dir: 'asc' },
      { id: 'rows', label: t('ui.sort.rows'), key: (g) => g.rows, kind: 'number' },
    ],
    'order',
  );
  const listed = useSorted(groups?.groups ?? NO_GROUPS, sort, [games, docs]);
  const r = useReplayStore.getState;
  // An overlay loaded straight into GPU tracks has its own panel (LeanOverlayPanel).
  if (!base || leanOverlayOf(base)) return null;
  if (groups === undefined) {
    return (
      <Section title={t('replay.overlay.title')} defaultOpen>
        <div className="hint">{t('replay.overlay.counting')}</div>
      </Section>
    );
  }
  if (!groups) {
    return (
      <Section title={t('replay.overlay.title')} defaultOpen>
        <div className="hint">{t('replay.overlay.single')}</div>
      </Section>
    );
  }
  const picked = overlay.groups;
  const isOn = (i: number) => picked === null || picked.includes(i);
  const nameOf = (id: string) => groupName(id, games, docs);
  return (
    <Section title={t('replay.overlay.title')} defaultOpen right={<span className="count">{int(picked?.length ?? groups.groups.length)}</span>}>
      <div className="hint">{t(groups.via === 'session' ? 'replay.overlay.hintSessions' : 'replay.overlay.hintMatches')}</div>
      <Segmented<OverlayColour>
        value={overlay.colour}
        options={[
          { value: 'team', label: t('replay.overlay.byTeam') },
          { value: 'group', label: t('replay.overlay.byGroup') },
        ]}
        onChange={(colour) => r().setOverlay({ colour })}
      />
      {players.length > 0 && (
        <div className="field">
          <div className="label">
            <span>{t('replay.overlay.only')}</span>
          </div>
          <select value={overlay.only ?? ''} onChange={(e) => r().setOverlay({ only: e.target.value || null })}>
            <option value="">{t('replay.overlay.everyone')}</option>
            {players.map((u) => (
              <option key={u.key} value={u.key}>
                {u.name}
              </option>
            ))}
          </select>
        </div>
      )}
      <Check label={t('replay.overlay.labels')} checked={labels} onChange={(v) => r().patchSaved({ overlayLabels: v })} />
      <Check label={t('replay.overlay.markers')} checked={markers} onChange={(v) => r().patchSaved({ overlayMarkers: v })} />
      <div className="row wrap" style={{ gap: 6, margin: '4px 0' }}>
        <button className="small link" onClick={() => r().setOverlay({ groups: null })}>
          {t('replay.overlay.all')}
        </button>
        <button className="small link" onClick={() => r().setOverlay({ groups: [] })}>
          {t('replay.overlay.none')}
        </button>
      </div>
      {groups.groups.length > 1 && <SortControl sort={sort} />}
      <div className="match-list overlay-list">
        {listed.map((g) => (
          <label key={g.index} className={`check${mineNow && !mineNow.has(g.index) ? ' dim' : ''}`} title={mineNow && !mineNow.has(g.index) ? t('replay.overlay.notIn') : undefined}>
            <input
              type="checkbox"
              checked={isOn(g.index)}
              onChange={(e) => {
                const now = picked ?? groups.groups.map((x) => x.index);
                const next = e.target.checked ? [...now, g.index] : now.filter((x) => x !== g.index);
                r().setOverlay({ groups: next.length === groups.groups.length ? null : next });
              }}
            />
            <span>{nameOf(g.id)}</span>
          </label>
        ))}
      </div>
      {picked !== null && picked.length === 0 && <div className="hint warn">{t('replay.overlay.nothing')}</div>}
    </Section>
  );
}
