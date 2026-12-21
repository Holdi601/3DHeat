/**
 * The one set of ways to open something, for whatever offers them: the
 * command palette today, a menu or a start page tomorrow. Each says what it
 * is, its icon and key, whether it can be done now, and does it on whatever
 * tab the viewer is: files go where that tab reads them (laps on Race,
 * coordinates on the World map, the plan's file on Tactics, the Source panel
 * everywhere else).
 *
 *   for (const c of openCommands(engine)) <MenuItem icon={c.icon} ... onClick={c.run} />
 *
 * Built when a menu opens (the recent ones are read from this browser's
 * storage), never on the frame path.
 */

import { pickData, useReopen } from '../../data/fileHandles';
import { loadHeatFile } from '../../globe/heatActions';
import { useLibrary } from '../../library/store';
import { t } from '../../i18n';
import { connect } from '../../live/live';
import { openGames } from '../../plugins/gamesStore';
import type { Engine } from '../../render/engine';
import { readAutosave } from '../../session/sessionFile';
import { useSessionStore } from '../../session/store';
import { reopenNow } from '../../session/workspaceKeep';
import { useRaceStore } from '../../state/raceStore';
import { useStore } from '../../state/store';
import { openSessionFile, restoreLastSession, takeFiles } from '../panels/OpenData';
import { loadLapFiles } from '../race/actions';
import { reveal } from './commands';
import { openHomes } from '../docks/homes';
import { useShell } from './shellStore';
import type { IconName } from './Icon';
import type { Workspace } from './keys';
import { comboText, shortcut } from './shortcuts';

export type OpenId = 'files' | 'folder' | 'session' | 'together' | 'live' | 'window' | 'map' | 'library' | 'extractors' | 'games' | 'mass' | 'reopen' | 'lastSession';

export interface OpenCommand {
  id: OpenId;
  label: string;
  /** More about it, for a tooltip. */
  title?: string;
  icon: IconName;
  /** Its shortcut's id (ui/shell/shortcuts.ts), and the key as text. */
  keyId?: string;
  keys?: string;
  /** What was open before, to list apart from the ways to open something new. */
  recent?: boolean;
  disabled?: boolean;
  run: () => void | Promise<void>;
}

/** Where the picked files of a tab go; `source` is the Source panel, on the Heatmap where the tab has none. */
export function filesGoTo(tab: Workspace, folder: boolean): 'laps' | 'coordinates' | 'plan' | 'source' {
  if (tab === 'race') return 'laps';
  if (tab === 'globe' && !folder) return 'coordinates';
  if (tab === 'plan' && !folder) return 'plan';
  return 'source';
}

/** Picks files (or a folder) and gives them to the tab's reader. */
export async function openPicked(engine: Engine | null, folder: boolean): Promise<void> {
  const to = filesGoTo(useRaceStore.getState().tab as Workspace, folder);
  // The plan's own Open and its mission formats, in its section.
  if (to === 'plan') {
    await reveal({ tab: 'plan', path: ['tactics.file'] });
    return;
  }
  const files = await pickData(folder, to !== 'coordinates');
  if (!files.length) return;
  if (to === 'laps') await loadLapFiles(files, () => engine?.frameDataset(true));
  else if (to === 'coordinates') await loadHeatFile(files[0].file);
  else await takeFiles(files);
}

/** The tabs with a "Map and background" section; from the others it is shown on the Heatmap. */
const LEVEL_TABS: readonly string[] = ['heat', 'match', 'race', 'plan'];

/** Everything that can be opened now, in the order a menu shows it: something new first, then what was open before. */
export function openCommands(engine: Engine | null): OpenCommand[] {
  const tab = useRaceStore.getState().tab as Workspace;
  const loading = useStore.getState().load.active;
  const ss = useSessionStore.getState();
  // A member of someone else's session has the host's state, not one of their own to open.
  const guest = ss.state === 'joined' && ss.role !== 'host';
  const keyed = (keyId: string) => ({ keyId, keys: shortcut(keyId)?.keys.map(comboText).join(' / ') });
  const docks = useShell.getState().layout === 'docks';
  const out: OpenCommand[] = [
    { id: 'files', label: t('app.empty.start.openFiles'), icon: 'file', ...keyed('openFiles'), disabled: loading, run: () => openPicked(engine, false) },
    { id: 'folder', label: t('app.empty.start.openFolder'), icon: 'folder', disabled: loading, run: () => openPicked(engine, true) },
    docks
      ? // The map is in the docks' window of what one needs once a session (ui/docks/homes.ts): it comes up as it was left.
        { id: 'window', label: t('docks.dw.open'), title: t('docks.dw.lead'), icon: 'plan', run: () => openHomes() }
      : { id: 'map', label: t('heat.levelPanel.title'), icon: 'plan', run: async () => void (await reveal({ tab: LEVEL_TABS.includes(tab) ? tab : 'heat', path: ['heat.levelPanel.title'] })) },
    { id: 'session', label: t('app.empty.start.openSession'), title: t('heat.sourcePanel.openSessionTitle'), icon: 'note', disabled: guest, run: () => openSessionFile() },
    { id: 'together', label: t('session.cmd.panel'), icon: 'people', run: () => useSessionStore.getState().setPanel(true) },
    { id: 'live', label: t('live.open'), title: t('live.openTitle'), icon: 'live', run: () => connect() },
    { id: 'library', label: t('library.title'), title: t('library.openTitle'), icon: 'all', ...keyed('library'), run: () => useLibrary.getState().setOpen(true) },
    { id: 'extractors', label: t('extractors.title'), icon: 'load', run: async () => void (await reveal({ tab: 'heat', path: ['extractors.title'] })) },
    { id: 'games', label: t('games.open'), icon: 'games', run: () => openGames() },
    { id: 'mass', label: t('mass.title'), icon: 'analyse', run: async () => void (await reveal({ tab: 'heat', path: ['mass.title'] })) },
  ];
  const re = useReopen.getState();
  if (re.offer === 'ask') out.push({ id: 'reopen', label: t('session.report.reopen', { n: re.count }), title: t('session.report.reopenTitle'), icon: 'sync', recent: true, disabled: loading, run: () => reopenNow() });
  const last = guest ? null : readAutosave();
  if (last && ss.state !== 'joined')
    out.push({
      id: 'lastSession',
      label: t('app.empty.start.restore', { time: new Date(last.savedAt).toLocaleString() }),
      title: t('app.empty.start.restoreTitle'),
      icon: 'clock',
      recent: true,
      run: () => restoreLastSession(),
    });
  return out;
}

/** Runs one of them by id (a button that is always there); false when it cannot be done now. */
export function runOpen(engine: Engine | null, id: OpenId): boolean {
  const c = openCommands(engine).find((x) => x.id === id);
  if (!c || c.disabled) return false;
  void c.run();
  return true;
}
