/**
 * "Add a game folder…": a game installed where nobody looks for it. The app's
 * own folder picker, or in a browser a field for the path; the manager tells
 * which games are in it and uses it only where a game's extractor finds the
 * game there (`native/crates/extractors/src/folders.rs`).
 */

import { useState } from 'react';
import { create } from 'zustand';
import { ask } from '../extractors/manager';
import { t, useLang } from '../i18n';
import { Dialog, toast } from '../ui/shell/kit';
import { useGames } from './gamesStore';
import type { Plugin } from './plugins';

interface Tauri {
  invoke(cmd: string, args?: Record<string, unknown>): Promise<unknown>;
}
const tauri = () => (globalThis as unknown as { __TAURI_INTERNALS__?: Tauri }).__TAURI_INTERNALS__ ?? null;

/** Whose folder is asked for: a game's, or whichever is in it. */
type For = Pick<Plugin, 'id' | 'name'> | null;

const useAsking = create<{ on: boolean; game: For; busy: boolean }>(() => ({ on: false, game: null, busy: false }));

interface Added {
  plugin: string;
  name: string;
  path: string;
}

/** Why the manager did not take a folder, in the page's language; its own words for a reason not known here. */
export function whyNot(e: unknown, game: For): string {
  const code = (e as { code?: string }).code ?? '';
  switch (code) {
    case 'otherGame':
      return t('games.folder.otherGame', { game: game?.name ?? '' });
    case 'noFolder':
    case 'noGame':
    case 'notInstall':
    case 'busy':
    case 'notKept':
      return t(`games.folder.${code}`);
    default:
      return String((e as Error).message ?? e);
  }
}

/** Uses the games in `path`; false where it was not taken (and it was said why). */
export async function takeFolder(path: string, game: For): Promise<boolean> {
  const { route, reload } = useGames.getState();
  if (!route || !path.trim() || useAsking.getState().busy) return false;
  useAsking.setState({ busy: true });
  try {
    const { added } = (await ask(route, 'POST', '/plugins/folder', { path, plugin: game?.id })) as { added: Added[] };
    toast(t('games.folder.added', { games: [...new Set(added.map((a) => a.name))].join(', ') }), 'good', 5000);
    const now = await reload();
    // What its extractors know of the maps was of the folder before.
    for (const a of added) {
      const p = now?.plugins.find((x) => x.id === a.plugin);
      if (p?.maps && p.installed) void ask(route, 'POST', `/status/${encodeURIComponent(p.maps.program)}?fresh=1`).then(reload, () => undefined);
    }
    return true;
  } catch (e) {
    toast(whyNot(e, game), 'bad', 8000);
    return false;
  } finally {
    useAsking.setState({ busy: false });
  }
}

/** Asks for the folder of `game`, or of any: the app's picker at once, in a browser the field. True once one was taken. */
export async function chooseFolder(game: For = null): Promise<boolean> {
  const tw = tauri();
  if (!tw) return useAsking.setState({ on: true, game }), false;
  const title = game ? t('games.folder.of', { game: game.name }) : t('games.folder.any');
  const path = (await tw.invoke('pick_folder', { title }).catch(() => null)) as string | null;
  return !!path && (await takeFolder(path, game));
}

/** The field for the path, where there is no folder picker. */
export function FolderDialog() {
  useLang();
  const { on, game, busy } = useAsking();
  const [path, setPath] = useState('');
  if (!on) return null;
  const close = () => {
    useAsking.setState({ on: false });
    setPath('');
  };
  return (
    <Dialog title={game ? t('games.folder.of', { game: game.name }) : t('games.folder.any')} onClose={close}>
      <form
        className="game-folder"
        onSubmit={(e) => {
          e.preventDefault();
          void takeFolder(path, game).then((ok) => ok && close());
        }}
      >
        <p className="hint">{t('games.folder.about')}</p>
        <div className="row">
          <input autoFocus type="text" value={path} placeholder={t('games.folder.path')} aria-label={t('games.folder.path')} data-testid="game-folder-path" onChange={(e) => setPath(e.target.value)} />
          <button type="submit" className="primary" disabled={busy || !path.trim()} data-usage="games:folder" data-testid="game-folder-ok">
            {t(busy ? 'games.folder.looking' : 'games.folder.ok')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** A Windows folder as Windows writes it: the plugins name theirs with `/`, and `C:/Games\X` was shown. */
export const shownPath = (path: string): string => (/^[A-Za-z]:[\\/]/.test(path) ? path.replaceAll('/', '\\') : path);

/** Where a game is, in its unfolded line: the folder, another one, and looking for it by itself again. */
export function FolderOf({ p }: { p: Plugin }) {
  const busy = useAsking((s) => s.busy);
  if (p.kind !== 'game' || !p.available) return null;
  const mine = !!p.givenFolders?.length;
  return (
    <div className="game-where" data-testid={`games-where-${p.id}`}>
      <span title={p.detected ?? ''}>{p.detected ? t(mine ? 'games.folder.yours' : 'games.folder.found', { folder: shownPath(p.detected) }) : t('games.line.off')}</span>
      <button type="button" disabled={busy} data-usage="games:folder" onClick={() => void chooseFolder(p)}>
        {t(p.detected ? 'games.folder.another' : 'games.step.where')}
      </button>
      {mine && (
        <button type="button" className="ghost" disabled={busy} data-usage="games:folderForget" onClick={() => void useGames.getState().act('POST', `/plugins/folder/forget/${encodeURIComponent(p.id)}`).catch((e) => toast(whyNot(e, p), 'bad', 6000))}>
          {t('games.folder.forget')}
        </button>
      )}
    </div>
  );
}
