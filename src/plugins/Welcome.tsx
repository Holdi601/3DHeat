/**
 * The first start (docs/getting-started.md): "Which games do you play?" with
 * the games found on this computer ticked, one click that installs their
 * plugins and gets their maps, and then the way to open a replay. Shown once,
 * where the app's manager answers and nothing is installed yet; "Not now"
 * also counts as answered (the Games page stays one click away).
 */

import { useEffect, useState } from 'react';
import { t, useLang } from '../i18n';
import { extractorIcon, hideBroken } from '../extractors/icon';
import { Dialog } from '../ui/shell/kit';
import { openData } from '../ui/panels/OpenData';
import { useGames, usePluginsPoll } from './gamesStore';
import { errorSentence, notOutYet, pluginError, pluginProgress, pluginStatus, welcomeDue, welcomeGames } from './plugins';
import './games.css';

/** Asks the manager once at the start whether the welcome is due. */
export function WelcomeHost() {
  useLang();
  const open = useGames((s) => s.welcome);
  useEffect(() => {
    let stop = false;
    void useGames
      .getState()
      .reload()
      .then((s) => {
        if (!stop && s && welcomeDue(s)) useGames.getState().setWelcome(true);
      });
    return () => {
      stop = true;
    };
  }, []);
  return open ? <Welcome /> : null;
}

function Welcome() {
  const state = useGames((s) => s.state);
  const act = useGames((s) => s.act);
  const [chosen, setChosen] = useState<Set<string> | null>(null);
  const [maps, setMaps] = useState(true);
  const [started, setStarted] = useState<string[] | null>(null);
  usePluginsPoll(true);
  // Which games' parts are out: asked once, so none is ticked that cannot be added yet.
  useEffect(() => void act('POST', '/plugins/refresh').catch(() => undefined), [act]);
  if (!state) return null;
  const games = welcomeGames(state);
  const picked = new Set([...(chosen ?? games.filter((p) => p.detected).map((p) => p.id))].filter((id) => !games.some((p) => p.id === id && notOutYet(p))));
  const close = (answered: boolean) => {
    if (answered && !started) void act('POST', '/plugins/welcome?done=1').catch(() => undefined);
    useGames.getState().setWelcome(false);
  };
  if (started) {
    const mine = state.plugins.filter((p) => started.includes(p.id));
    // Not installed and no error yet counts as working: the first answer after the click may
    // still show the game as it was before.
    const working = mine.some((p) => ['busy', 'extracting'].includes(pluginStatus(p)) || (!p.installed && !pluginError(p)));
    return (
      <Dialog title={t('games.welcome.title')} onClose={() => close(false)} className="games-welcome">
        <div data-testid="welcome-progress">
          <p>{working ? t('games.welcome.working') : t('games.welcome.ready')}</p>
          <ul className="games-list">
            {mine.map((p) => {
              const s = pluginStatus(p);
              const pct = pluginProgress(p);
              const err = pluginError(p);
              return (
                <li key={p.id} data-status={s}>
                  <img src={extractorIcon(p.main, 24)} alt="" width={20} height={20} onError={hideBroken} />
                  <span>{p.name}</span>
                  <span className="hint">
                    {err
                      ? errorSentence(err)
                      : s === 'busy'
                        ? pct != null
                          ? t('games.downloading', {
                              pct: Math.round(pct * 100),
                            })
                          : t('games.installing')
                        : s === 'extracting'
                          ? t('games.extracting')
                          : p.installed
                            ? t('games.welcome.done')
                            : t('games.installing')}
                  </span>
                </li>
              );
            })}
          </ul>
          <p className="hint">{t('games.welcome.background')}</p>
          <div className="dialog-actions">
            <button type="button" onClick={() => (close(false), useGames.getState().setPage(true))}>
              {t('games.welcome.seeGames')}
            </button>
            <button type="button" className="primary" data-testid="welcome-open-replay" onClick={() => (close(false), void openData(false))}>
              {t('games.welcome.openReplay')}
            </button>
          </div>
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog title={t('games.welcome.title')} onClose={() => close(true)} className="games-welcome">
      <div data-testid="welcome">
        <p>{t('games.welcome.hello')}</p>
        <h3>{t('games.welcome.which')}</h3>
        <ul className="games-pick">
          {games.map((p) => (
            <li key={p.id}>
              <label>
                <input
                  type="checkbox"
                  checked={picked.has(p.id)}
                  disabled={notOutYet(p)}
                  data-testid={`welcome-pick-${p.id}`}
                  onChange={(e) => {
                    const next = new Set(picked);
                    if (e.target.checked) next.add(p.id);
                    else next.delete(p.id);
                    setChosen(next);
                  }}
                />
                <img src={extractorIcon(p.main, 24)} alt="" width={20} height={20} onError={hideBroken} />
                <span>{p.name}</span>
                {notOutYet(p) ? (
                  <span className="games-badge">{t('games.notOutYet')}</span>
                ) : (
                  p.detected && <span className="games-badge b-found">{t('games.status.found')}</span>
                )}
              </label>
            </li>
          ))}
        </ul>
        {games.length === 0 && <p className="hint">{t('games.welcome.none')}</p>}
        <label className="games-auto">
          <input type="checkbox" checked={maps} onChange={(e) => setMaps(e.target.checked)} />
          {t('games.welcome.maps')}
        </label>
        <p className="hint">{t('games.welcome.later')}</p>
        <div className="dialog-actions">
          <button type="button" onClick={() => close(true)} data-testid="welcome-skip">
            {t('games.welcome.skip')}
          </button>
          <button
            type="button"
            className="primary"
            disabled={picked.size === 0}
            data-testid="welcome-install"
            onClick={() => {
              const ids = [...picked];
              setStarted(ids);
              // Without the tick no map comes by itself, later neither.
              if (!maps) void act('POST', '/content/settings?autoExtractNew=0').catch(() => undefined);
              void act('POST', '/plugins/setup', {
                plugins: ids,
                extract: maps,
              }).catch(() => undefined);
            }}
          >
            {t('games.welcome.install', { count: picked.size })}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
