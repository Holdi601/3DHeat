/**
 * Opening real data, from wherever the viewer is: the start screen over an
 * empty view, a drop on the view, and the Source panel's own buttons. Files
 * picked or dropped outside the Source panel are handed to it (`handPicked`),
 * so they go through the same preview, mapping and fit check as a pick there.
 * Laps go to the Race tab, replays as a game wrote them are converted first
 * (open/openReplay.tsx), and what 3DHeat cannot read is said over the view.
 *
 * The start screen is the first thing a new user sees, so it leads with
 * Open files: someone who has replays or tables wants them on the screen. The
 * generated sample is a small link under it, for a look around without data;
 * the generator itself is a developer tool (`DevToolsPanel`).
 */

import { connect } from '../../live/live';
import { noteNames } from '../../crash/trail';
import { useEffect, useMemo, useState } from 'react';
import { filesFromDataTransfer, type PickedFile } from '../../data/filePick';
import { pickData } from '../../data/fileHandles';
import { inNativeApp } from '../../data/native/core';
import { listLevels } from '../../data/levelLibrary';
import { generatePerfData } from '../../data/perfData';
import { t, useLang, dateTime } from '../../i18n';
import { useRaceStore } from '../../state/raceStore';
import { useStore } from '../../state/store';
import { handPicked } from '../../session/dataRefs';
import { readAutosave } from '../../session/sessionFile';
import { useSessionStore } from '../../session/store';
import { reveal } from '../shell/commands';
import { showInHost } from '../shell/placement';
import { sectionMounted } from '../shell/sections';
import { panelHidden, setPanelHidden, taskOf, useShell } from '../shell/shellStore';
import { fetchCatalogIndex } from '../../data/catalogIndex';
import { openGames } from '../../plugins/gamesStore';
import { lib } from '../../library/api';
import { groupFilter, openTogether } from '../../library/groups';
import { sortFiles } from '../../open/sortFiles';
import { toast } from '../shell/kit';
import { runShortcut } from '../shell/shortcuts';
import { mostMatchesMap } from './mostMatches';
import { LatestMatches, useLatestMatches } from './LatestMatches';

/** The kinds of file the drop zone and the pickers take, as the drop zone lists them. */
const DATA_EXTENSIONS = '.parquet · .csv · .tsv · .3dheat · .acmi · .json · .jsonl · .gpx · .kml · .kmz · .nmea · .igc · .fit';

/** What the drop field takes, under its words: in the app also what a game wrote itself. */
export function DropKinds() {
  return (
    <span style={{ opacity: 0.7 }}>
      {DATA_EXTENSIONS}
      {inNativeApp() && (
        <>
          <br />
          {t('opening.dropToo')}
        </>
      )}
    </span>
  );
}

/** The size of the start screen's sample: enough to look like something, quick on any machine. */
const SAMPLE_ROWS = 1_000_000;

const SOURCE = 'heat.sourcePanel.title';

/** The Source panel's place shown - the side panel, on a group that holds it - so the mapping and Load are in sight. */
export function showLoadGroup(): void {
  // In the docks the load card over the view says it all (LoadCard.tsx); the window with the panel stays out of the way.
  if (useShell.getState().layout === 'docks') return;
  if (showInHost(SOURCE)) return;
  const shell = useShell.getState();
  if (panelHidden(shell)) setPanelHidden(false);
  const tab = useRaceStore.getState().tab;
  const task = taskOf(shell.task, tab);
  if (task !== 'all' && task !== 'load') shell.setTask(tab, 'load');
}

/** The Source panel on the page: on a tab without one (Race, Tactics, World map) the Heatmap is opened for it. */
async function sourceHere(): Promise<void> {
  const race = useRaceStore.getState();
  // (A panel out of sight, `SourceInWaiting`, is none to pick in.)
  if (!['heat', 'match', 'vehicle'].includes(race.tab)) race.setTab('heat');
  else if (sectionMounted(SOURCE)) return;
  // Until it is drawn (a tab puts its panels up over some frames); 5 s at most.
  for (let i = 0; i < 100 && !sectionMounted(SOURCE); i++) await new Promise((r) => setTimeout(r, 50));
}

/** Opens files: to the Source panel as if picked there, laps on the Race tab, a game's own replays by way of its converter. */
export async function takeFiles(files: PickedFile[]): Promise<void> {
  if (!files.length) return;
  // Their names never go into a crash report (`crash/trail.ts`).
  noteNames(files.flatMap((f) => [f.file.name, f.relativePath]));
  const s = await sortFiles(files);
  if (!s.data) {
    if (s.session) return openSessionFile(s.session.file);
    if (s.laps.length) {
      useRaceStore.getState().setTab('race');
      const { loadLapFiles } = await import('../race/actions');
      return loadLapFiles(s.laps, () => void runShortcut('frame'));
    }
    if (s.replays.length) return (await import('../../open/openReplay')).openReplays(s.replays.map((f) => f.file));
    return cannotRead(files);
  }
  if (s.replays.length) toast(t('opening.leftOut', { count: s.replays.length }), 'info', 6000);
  await sourceHere();
  showLoadGroup();
  handPicked(files);
}

/** Nothing 3DHeat reads was among the files: said over the view, with what it does read. */
function cannotRead(files: PickedFile[]): void {
  const empty = files.every((f) => f.file.size === 0);
  toast(t(empty ? 'opening.empty' : 'opening.unread', { count: files.length, name: files[0].file.name }), 'warn', 12_000);
}

/** A file or folder picker, its pick opened. */
export async function openData(directory: boolean): Promise<void> {
  await takeFiles(await pickData(directory, true));
}

/** Files dropped on the view, handed to the Source panel. */
export async function dropData(dt: DataTransfer): Promise<void> {
  await takeFiles(await filesFromDataTransfer(dt));
}

/** The session panel's file picker, or `file` at once: a saved `.3dheat-session` (views, notes, the board, the data it names). */
export function openSessionFile(file?: File): void {
  // Opened by the session layer; its report shows in the data panel, the server's panel is not needed for it.
  showLoadGroup();
  window.dispatchEvent(new CustomEvent('heat3d:open-session', { detail: file }));
}

/** Takes up the last session kept in this browser (the session layer does it, its report shows in the data panel). */
export function restoreLastSession(): void {
  showLoadGroup();
  window.dispatchEvent(new Event('heat3d:restore-session'));
}

/** The last session, kept in this browser, to take up again: a line with a link, or nothing. */
export function RecentSession() {
  useLang();
  const state = useSessionStore((s) => s.state);
  const role = useSessionStore((s) => s.role);
  const auto = useMemo(() => (state !== 'joined' ? readAutosave() : null), [state]);
  if (!auto || (state === 'joined' && role !== 'host')) return null;
  return (
    <button
      type="button"
      className="link"
      data-testid="recent-session"
      title={t('app.empty.start.restoreTitle')}
      onClick={restoreLastSession}
    >
      {t('app.empty.start.restore', { time: dateTime(auto.savedAt) })}
    </button>
  );
}

/** How many levels are ready to put under the data: the library's and the levels folder's. */
function useLevelCount(): number {
  const [library, setLibrary] = useState(0);
  const [folder, setFolder] = useState(0);
  useEffect(() => {
    let stop = false;
    void listLevels()
      .then((l) => !stop && setLibrary(l.length))
      .catch(() => undefined);
    // The levels folder, where a local server has one (a hosted build has none).
    fetchCatalogIndex()
      .then((ix) => {
        if (!stop && ix && Array.isArray(ix.items)) setFolder(ix.items.filter((i) => i.kind === 'level' || i.kind === 'course').length);
      })
      .catch(() => undefined);
    return () => {
      stop = true;
    };
  }, []);
  return library + folder;
}

/** The Library's map with the most matches, as one quiet row: one click opens them all as a heat map (DESIGN.md R3-3). */
function AllOnMap() {
  const [best, setBest] = useState<ReturnType<typeof mostMatchesMap>>(null);
  useEffect(() => {
    let stop = false;
    lib.groups({ kind: ['match', 'recording'], missing: false }).then(
      (r) => !stop && setBest(mostMatchesMap(r.groups)),
      () => undefined,
    );
    return () => {
      stop = true;
    };
  }, []);
  if (!best) return null;
  return (
    <button type="button" className="start-all-map" data-testid="start-all-map" data-usage="start:allOnMap" onClick={() => void openTogether(groupFilter({ kind: ['match', 'recording'] }, best))}>
      {t('app.empty.start.allOnMap', { count: best.count, map: best.map })}
    </button>
  );
}

/** The made-up match to look around with. */
export const openSample = () => void generatePerfData({ rows: SAMPLE_ROWS });

/**
 * Over the empty view of the Heatmap and Match workspaces: open files (the one
 * primary action), a folder or a session, what can be opened, the last
 * session, the levels at hand, and - small, last - a generated sample.
 */
export function StartScreen() {
  useLang();
  const busy = useStore((s) => s.load.active);
  const levels = useLevelCount();
  const got = useLatestMatches();
  const latest = (got?.items.length ?? 0) > 0;
  return (
    <div className={`empty-state start${latest ? ' has-latest' : ''}`} data-testid="start-screen">
      {!latest && <img className="start-logo" src={`${import.meta.env.BASE_URL}brand/banner-transparent.svg`} alt="3DHeat" draggable={false} />}
      <h2>{t(latest ? 'start.latest.headline' : 'app.empty.start.title')}</h2>
      <div>{t(latest ? 'start.latest.hint' : 'app.empty.start.hint')}</div>
      <LatestMatches got={got} />
      <div className="start-actions">
        <button type="button" className="primary" data-testid="start-open-files" disabled={busy} onClick={() => void openData(false)}>
          {t('app.empty.start.openFiles')}
        </button>
        <button type="button" disabled={busy} onClick={() => void openData(true)}>
          {t('app.empty.start.openFolder')}
        </button>
        <button type="button" onClick={() => openSessionFile()} title={t('heat.sourcePanel.openSessionTitle')}>
          {t('app.empty.start.openSession')}
        </button>
        <button type="button" data-testid="start-live" onClick={() => connect()} title={t('live.openTitle')}>
          {t('live.open')}
        </button>
      </div>
      <AllOnMap />
      <div className="start-formats">{t(inNativeApp() ? 'opening.formats' : 'app.empty.start.formats')}</div>
      <RecentSession />
      <button type="button" className="link" data-testid="start-games" onClick={() => openGames()}>
        {t('games.open')}
      </button>
      {levels > 0 && (
        <button type="button" className="link" onClick={() => void reveal({ path: ['heat.levelPanel.title'] })}>
          {t('app.empty.start.levels', { count: levels })}
        </button>
      )}
      <button
        type="button"
        className="link start-sample"
        data-testid="start-sample"
        disabled={busy}
        title={t('app.empty.start.sampleTitle')}
        onClick={openSample}
      >
        {t('app.empty.start.sample')}
      </button>
    </div>
  );
}
