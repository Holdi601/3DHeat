/**
 * The Games page: one card per game plugin (docs/plugins.md). Games found on
 * this computer come first. Each card installs everything 3DHeat needs for
 * that game in one click and gets its maps, shows its updates (installed only
 * after the user saw the version and notes, unless "Update automatically" is
 * on), and removes it again. Without the manager (a plain web build) it says
 * where 3DHeat with the manager is downloaded.
 */

import { useEffect, useState } from 'react';
import { t, useLang } from '../i18n';
import { formatBytes } from '../data/memory';
import { extractorIcon, hideBroken } from '../extractors/icon';
import { heldBack, releasesUrl } from '../extractors/manager';
import { ContentWatchBar, NewContentBadge } from '../extractors/ContentNotices';
import { FullPage } from '../ui/docks/FullPage';
import { useShell } from '../ui/shell/shellStore';
import { confirmDialog, Dialog, toast } from '../ui/shell/kit';
import { openGames, useGames, usePluginsPoll } from './gamesStore';
import {
  contentAction,
  contentToGet,
  MANIFESTS,
  errorSentence,
  holdOf,
  pluginError,
  pluginProgress,
  pluginStatus,
  updatesQuery,
  type Plugin,
  type PluginsState,
} from './plugins';
import { extractWords } from './extractWords';
import { chooseFolder, FolderOf, shownPath } from './GameFolder';
import { GameLines, GameSide } from './GameLines';
import { wholeGame } from './gameLine';
import { askAllMaps, someMapsWords } from './getMap';
import './games.css';

const APP_RELEASES = 'https://github.com/Holdi601/3DHeat/releases/latest';

/** The extractor is open or at work already (`manager.rs`, `run`): said, but nothing failed. */
export const refusedOnly = (e: unknown) => /already open|extracting maps/.test(String((e as Error)?.message ?? e));

export function GamesPage() {
  useLang();
  const open = useGames((s) => s.page);
  const docks = useShell((s) => s.layout === 'docks');
  usePluginsPoll(open);
  if (!open) return null;
  const close = () => useGames.getState().setPage(false);
  // A page of its own in the docks, a dialog over the viewer in the classic layout.
  if (docks) return <Page onBack={close} />;
  return (
    <Dialog title={t('games.title')} onClose={close} className="games-page" wide>
      <GamesBody />
    </Dialog>
  );
}

function Page({ onBack }: { onBack: () => void }) {
  const [words, setWords] = useState('');
  return (
    <FullPage id="games" title={t('games.title')} about={t('games.about')} side={<GameSide words={words} setWords={setWords} />} onBack={onBack}>
      <GamesBody words={words} />
    </FullPage>
  );
}

function GamesBody({ words }: { words?: string }) {
  const { looked, route, state, error } = useGames();
  if (!looked) return <div className="hint">{t('games.looking')}</div>;
  if (!route || !state) return <NoManager />;
  // The docks' lines: they search, the cards do not.
  if (words !== undefined)
    return (
      <>
        {error && (
          <div className="games-error" role="alert">
            {error}
          </div>
        )}
        <GameLines state={state} words={words} />
      </>
    );
  const games = state.plugins.filter((p) => p.kind === 'game');
  const tools = state.plugins.filter((p) => p.kind === 'tool');
  return (
    <div className="games-body" data-testid="games-page">
      <p className="hint">{t('games.intro')}</p>
      {/* New content the regular look found, and its setting (src/extractors/ContentNotices.tsx). */}
      <ContentWatchBar />
      {error && (
        <div className="games-error" role="alert">
          {error}
        </div>
      )}
      <div className="games-grid">
        {games.map((p) => (
          <Card key={p.id} p={p} state={state} />
        ))}
      </div>
      {tools.length > 0 && (
        <>
          <h3 className="games-section">{t('games.tools')}</h3>
          <p className="hint">{t('games.toolsHint')}</p>
          <div className="games-grid">
            {tools.map((p) => (
              <Card key={p.id} p={p} state={state} />
            ))}
          </div>
        </>
      )}
      <Footer state={state} />
    </div>
  );
}

function Footer({ state }: { state: PluginsState }) {
  const act = useGames((s) => s.act);
  const [looking, setLooking] = useState(false);
  return (
    <div className="games-footer">
      <label className="games-auto">
        <input
          type="checkbox"
          checked={state.settings.autoUpdate}
          onChange={(e) => void act('POST', `/settings?autoUpdate=${e.target.checked ? 1 : 0}`).catch(() => undefined)}
        />
        {t('games.autoUpdate')}
      </label>
      <span className="hint">{state.free != null ? t('games.free', { size: formatBytes(state.free) }) : ''}</span>
      <button type="button" title={t('games.folder.about')} data-usage="games:folder" data-testid="games-add-folder" onClick={() => void chooseFolder()}>
        {t('games.folder.add')}
      </button>
      <button
        type="button"
        disabled={looking}
        onClick={() => {
          setLooking(true);
          void act('POST', '/plugins/refresh?fresh=1')
            .catch(() => undefined)
            .finally(() => setLooking(false));
        }}
      >
        {looking ? t('games.lookingUpdates') : t('games.lookUpdates')}
      </button>
    </div>
  );
}

function icon(p: Plugin, route: { base: string } | null): string {
  return p.icon && route ? `${route.base}/plugins/icon/${encodeURIComponent(p.id)}` : extractorIcon(p.main, 64);
}

type ContentCap = 'catalogue' | 'models';
type Words = { get: string; update: string; ready: string; getting: string };
const CONTENT_WORDS: Record<ContentCap, Words> = {
  catalogue: { get: 'games.getCatalogue', update: 'games.updateCatalogue', ready: 'games.catalogueReady', getting: 'games.gettingCatalogue' },
  models: { get: 'games.getModels', update: 'games.updateModels', ready: 'games.modelsReady', getting: 'games.gettingModels' },
};

/** A catalogue that is not vehicles and weapons: cars and tracks, or characters and items. */
type CatalogueKind = 'racing' | 'characters';
const CATALOGUE_KIND: Record<string, CatalogueKind> = {
  acc: 'racing',
  acevo: 'racing',
  acrally: 'racing',
  assettocorsa: 'racing',
  beamng: 'racing',
  forza: 'racing',
  dota2: 'characters',
  riot: 'characters',
};
const CATALOGUE_WORDS: Record<CatalogueKind, Words & { cap: string }> = {
  racing: {
    cap: 'games.cap.catalogueRacing',
    get: 'games.getCatalogueRacing',
    update: 'games.updateCatalogueRacing',
    ready: 'games.catalogueReadyRacing',
    getting: 'games.gettingCatalogueRacing',
  },
  characters: {
    cap: 'games.cap.catalogueCharacters',
    get: 'games.getCatalogueCharacters',
    update: 'games.updateCatalogueCharacters',
    ready: 'games.catalogueReadyCharacters',
    getting: 'games.gettingCatalogueCharacters',
  },
};

/** The words for `cap`, fitted to the game: "Get the car and track list" for a racing game. */
export function contentWords(p: Plugin, cap: ContentCap): Words {
  const kind = cap === 'catalogue' ? CATALOGUE_KIND[p.id] : undefined;
  return kind ? CATALOGUE_WORDS[kind] : CONTENT_WORDS[cap];
}

/** The tag for a capability on the game's card. */
function capWord(p: Plugin, c: string): string {
  const kind = CATALOGUE_KIND[p.id];
  if (c === 'catalogue' && kind) return t(CATALOGUE_WORDS[kind].cap);
  if (c === 'replays' && p.replays?.live) return t('games.cap.replaysLive');
  return t(`games.cap.${c}`);
}

/** Gets a plugin's catalogue or models: what is not up to date, or all of it again. False when there is nothing to get. */
export async function getContent(p: Plugin, cap: ContentCap): Promise<boolean> {
  const { act, reload } = useGames.getState();
  const c = p[cap];
  if (!c) return false;
  let now = c;
  if (!c.known || !c.entries.length) {
    // Nobody asked the program what it lists yet: ask, then read the plugin again.
    await act('POST', `/status/${encodeURIComponent(c.program)}`);
    const s = await reload();
    now = s?.plugins.find((x) => x.id === p.id)?.[cap] ?? c;
  }
  const ids = contentToGet(now);
  if (!ids.length) {
    toast(t('games.noContent'), 'bad', 6000);
    return false;
  }
  await act('POST', `/extract/${encodeURIComponent(c.program)}`, { content: ids });
  return true;
}

/** "Get the vehicle and weapon list" / "Get the 3D models": the program's content entries of that kind. */
function ContentButton({
  p,
  cap,
  getting,
  setGetting,
  place,
}: {
  p: Plugin;
  cap: ContentCap;
  getting: ContentCap | null;
  setGetting: (c: ContentCap | null) => void;
  /** `line`: the "up to date" line over the buttons; `actions`: the button among them. */
  place: 'line' | 'actions';
}) {
  const c = p[cap];
  const what = contentAction(c);
  if (!c || what === 'none' || (what === 'ready') !== (place === 'line')) return null;
  const words = contentWords(p, cap);
  const get = async () => {
    setGetting(cap);
    try {
      if (!(await getContent(p, cap))) setGetting(null);
    } catch (e) {
      setGetting(null);
      toast(String((e as Error).message ?? e), 'bad', 6000);
    }
  };
  if (what === 'ready')
    return (
      <div className="hint games-content" data-content={cap}>
        {t(words.ready)}{' '}
        <button type="button" className="link" disabled={!!getting} onClick={() => void get()} data-testid={`games-${cap}-${p.id}`}>
          {t('games.getAgain')}
        </button>
      </div>
    );
  return (
    <button type="button" disabled={!!getting} onClick={() => void get()} data-content={cap} data-testid={`games-${cap}-${p.id}`}>
      {t(what === 'update' ? words.update : words.get)}
    </button>
  );
}

/** One game, with everything its tool can do. `inside` the docks' unfolded line, the line has its name, its state and its next step. */
export function Card({ p, state, inside = false }: { p: Plugin; state: PluginsState; inside?: boolean }) {
  const route = useGames((s) => s.route);
  const act = useGames((s) => s.act);
  const [asking, setAsking] = useState(false);
  // Which content the user asked for, while it is got (the maps' words would be wrong then).
  const [getting, setGetting] = useState<ContentCap | null>(null);
  const contentRunning = !!(p.catalogue?.extract?.running || p.models?.extract?.running);
  useEffect(() => {
    if (!getting) return;
    // Over once the extract ran and ended (or never started: a few seconds of grace).
    if (contentRunning) return;
    const id = setTimeout(() => setGetting(null), 4000);
    return () => clearTimeout(id);
  }, [getting, contentRunning]);
  const status = pluginStatus(p);
  const progress = pluginProgress(p);
  const err = pluginError(p);
  const size = p.programs.filter((x) => x.needed && !x.installed).reduce((s, x) => s + (x.latestSize ?? 0), 0);
  const notOut = p.programs.find((x) => x.needed && !x.installed && x.latestError)?.latestError;
  // Without internet the button stays: the next press looks again.
  const noNet = holdOf(notOut) === 'noNet';
  const held = p.programs.filter((x) => x.needed).map(heldBack).find((h) => !!h);
  const counts = p.maps?.counts;
  const busy = status === 'busy' || status === 'extracting';
  const install = (only?: string) =>
    act('POST', `/plugins/install/${encodeURIComponent(p.id)}?extract=1${only ? `&only=${only}` : ''}`).catch((e) =>
      toast(String((e as Error).message ?? e), 'bad', 6000),
    );
  const post = (path: string, json?: unknown) => act('POST', path, json).catch((e) => toast(String((e as Error).message ?? e), 'bad', 6000));
  const getNew = async () => {
    if (counts && wholeGame(counts) && !(await askAllMaps(p, state.free))) return;
    await post(`/extract/${encodeURIComponent(p.maps!.program)}`, { new: true });
  };
  // Whatever its programs fetch can be ended, at any time.
  const stop = () => {
    for (const x of new Set([p.maps, p.models, p.catalogue].filter((c) => c?.extract?.running).map((c) => c!.program))) void post(`/cancel/${encodeURIComponent(x)}`);
  };
  return (
    <section className={`games-card is-${status}`} data-plugin={p.id} data-status={status}>
      {!inside && (
      <div className="games-card-head">
        <img src={icon(p, route)} alt="" width={40} height={40} onError={hideBroken} />
        <div>
          <h3>{p.name}</h3>
          <div className="games-badges">
            <span className={`games-badge b-${status}`}>
              {status === 'extracting' && getting
                ? t('games.status.getting')
                : t(`games.status.${status}`, {
                    version: p.version ?? '',
                    to: p.updates[0]?.to ?? '',
                  })}
            </span>
            {p.detected && status !== 'found' && <span className="games-badge b-found">{t('games.status.found')}</span>}
            {/* New content the regular look found for this game (src/extractors/ContentNotices.tsx). */}
            <NewContentBadge id={p.main} />
          </div>
        </div>
      </div>
      )}
      <p className="games-what">{p.what}</p>
      <ul className="games-caps" aria-label={t('games.capsLabel')}>
        {p.caps.map((c) => (
          <li key={c}>{capWord(p, c)}</li>
        ))}
      </ul>
      {!inside && progress != null && (
        <div className="games-progress" role="progressbar" aria-valuenow={Math.round(progress * 100)} aria-valuemin={0} aria-valuemax={100}>
          <div style={{ width: `${Math.round(progress * 100)}%` }} />
        </div>
      )}
      {!inside && status === 'busy' && (
        <div className="hint">{progress != null ? t('games.downloading', { pct: Math.round(progress * 100) }) : t('games.installing')}</div>
      )}
      {!inside && status === 'extracting' && getting && <div className="hint">{t(contentWords(p, getting).getting)}</div>}
      {!inside && status === 'extracting' && !getting && (
        <div className="hint">{extractWords(p.maps?.extract)}</div>
      )}
      {!inside && status === 'extracting' && (
        <button type="button" className="small" onClick={stop} data-testid={`games-stop-${p.id}`}>
          {t('maps.stop')}
        </button>
      )}
      {err && !(notOut && !p.installed) && <div className="games-error">{errorSentence(err)}</div>}
      {!inside && p.installed && counts && counts.new > 0 && !busy && (
        <div className="games-new">
          {wholeGame(counts) ? someMapsWords(p) : t('games.newMaps', { count: counts.new })}{' '}
          <button
            type="button"
            className="link"
            onClick={() => void getNew()}
          >
            {t(wholeGame(counts) ? 'maps.all.button' : 'games.getMaps')}
          </button>
        </div>
      )}
      {p.installed && p.replayFolders.length > 0 && <div className="hint games-folder">{t('games.replaysIn', { folder: shownPath(p.replayFolders[0].path) })}</div>}
      {!inside && <FolderOf p={p} />}
      {p.installed && p.retired.length > 0 && <div className="hint">{t('games.retired')}</div>}
      {p.installed && !busy && (
        <>
          <ContentButton p={p} cap="catalogue" getting={getting} setGetting={setGetting} place="line" />
          <ContentButton p={p} cap="models" getting={getting} setGetting={setGetting} place="line" />
        </>
      )}
      {held && <div className="hint" data-testid={`games-held-${p.id}`}>{t('games.needsApp', { version: held.version, app: held.app })}</div>}
      <div className="games-actions">
        {status === 'unavailable' && <span className="hint">{t('games.unavailable')}</span>}
        {!inside && (status === 'found' || status === 'missing' || status === 'partial' || (status === 'failed' && !p.installed)) && (
          <button type="button" className="primary" disabled={!!notOut && !noNet && !p.partial} onClick={() => void install()} data-testid={`games-install-${p.id}`}>
            {status === 'partial' ? t('games.finish') : t('games.install')}
            {size > 0 && <span className="games-size"> {formatBytes(size)}</span>}
          </button>
        )}
        {notOut && !p.installed && <span className="hint">{holdOf(notOut) ? errorSentence(notOut) : t('games.notOut', { why: notOut })}</span>}
        {!inside && status === 'update' && (
          <button type="button" className="primary" onClick={() => setAsking(true)} data-testid={`games-update-${p.id}`}>
            {t('games.update', { to: p.updates[0].to })}
          </button>
        )}
        {(p.installed || p.partial) && !busy && (
          <button
            type="button"
            onClick={async () => {
              if (await confirmDialog(t('games.removeAsk', { name: p.name }), t('games.remove')))
                void act('POST', `/plugins/remove/${encodeURIComponent(p.id)}`).catch(() => undefined);
            }}
          >
            {t('games.remove')}
          </button>
        )}
        {p.installed && !busy && (
          <>
            <ContentButton p={p} cap="catalogue" getting={getting} setGetting={setGetting} place="actions" />
            <ContentButton p={p} cap="models" getting={getting} setGetting={setGetting} place="actions" />
          </>
        )}
        {p.installed && !busy && (
          <button
            type="button"
            className="link"
            onClick={() => void act('POST', `/run/${encodeURIComponent(p.main)}`).catch((e) => toast(String((e as Error).message ?? e), refusedOnly(e) ? 'warn' : 'bad', 6000))}
          >
            {t('games.openWindow')}
          </button>
        )}
      </div>
      {asking && <UpdateDialog p={p} onClose={() => setAsking(false)} />}
      {state.settings.autoUpdate && status === 'update' && <div className="hint">{t('games.autoSoon')}</div>}
    </section>
  );
}

/** What an update of a game's tool brings, and whether to have it: nothing is installed without the answer. */
export function UpdateDialog({ p, onClose }: { p: Plugin; onClose: () => void }) {
  const act = useGames((s) => s.act);
  return (
    <Dialog title={t('games.updateTitle', { name: p.name })} onClose={onClose}>
      {p.updates.map((u) => (
        <div key={u.id} className="games-update">
          <strong>{t('games.updateLine', { from: u.from, to: u.to })}</strong>
          <div className="games-notes">{u.notes?.trim() || t('games.noNotes')}</div>
        </div>
      ))}
      <div className="dialog-actions">
        <button
          type="button"
          onClick={() => {
            onClose();
            for (const u of p.updates) void act('POST', `/skip/${encodeURIComponent(u.id)}?version=${encodeURIComponent(u.to)}`).catch(() => undefined);
          }}
        >
          {t('games.skip')}
        </button>
        <button type="button" onClick={() => onClose()}>
          {t('games.later')}
        </button>
        <button
          type="button"
          className="primary"
          onClick={() => {
            onClose();
            void act('POST', `/plugins/install/${encodeURIComponent(p.id)}?extract=1&only=${updatesQuery(p.updates)}`).catch((e) => toast(String((e as Error).message ?? e), 'bad', 6000));
          }}
        >
          {t('games.updateNow')}
        </button>
      </div>
    </Dialog>
  );
}

/** Without the manager: which games 3DHeat has plugins for, and where the app with the manager is. */
function NoManager() {
  return (
    <div className="games-body" data-testid="games-no-manager">
      <p>{t('games.noManager')}</p>
      <p>
        <a href={APP_RELEASES} target="_blank" rel="noreferrer" className="games-get">
          {t('games.getApp')}
        </a>
      </p>
      <ul className="games-list">
        {MANIFESTS.filter((m) => m.kind === 'game').map((m) => (
          <li key={m.id}>
            <img src={extractorIcon(m.programs.find((p) => !p.legacy)?.id ?? '', 24)} alt="" width={20} height={20} onError={hideBroken} />
            <span>{m.name}</span>
            <a href={releasesUrl(m.programs.find((p) => !p.legacy)?.repo ?? '')} target="_blank" rel="noreferrer" className="hint">
              {t('games.alone')}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

export { openGames };
