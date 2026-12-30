/**
 * The top bar of the docks: "Open" with everything one does once a session,
 * the workspaces, Your games, Find anything, Watch together, Reports and the key overview. It
 * draws again when a tab, the session or the language changes, never per
 * frame. The settings have no button of their own here: they are in the Open
 * menu, in Find anything and on Ctrl+comma, on a page of their own.
 */

import { useEffect, useRef, useState } from 'react';
import { t, useLang } from '../../i18n';
import { connLabel } from '../../session/connText';
import { GamesButton } from '../../plugins/GamesButton';
import { useSessionStore } from '../../session/store';
import { useEngine } from '../EngineContext';
import { ReportsButton } from '../reports/ReportsButton';
import { Icon } from '../shell/Icon';
import { WorkspaceBar } from '../shell/Shell';
import { keyText } from '../shell/shortcuts';
import { useShell } from '../shell/shellStore';
import { onOpenMenu } from './homes';
import { OpenMenu } from './OpenMenu';

export function TopBar() {
  useLang();
  const engine = useEngine();
  const [menu, setMenu] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const sheet = useShell((s) => s.sheet);
  // The palette leads to what is in the menu by opening it.
  useEffect(() => onOpenMenu(() => setMenu(true)), []);
  return (
    <header className="dock-top" data-testid="dock-top">
      <div className="dock-open">
        <button
          ref={button}
          type="button"
          className={`dock-brand${menu ? ' on' : ''}`}
          aria-haspopup="menu"
          aria-expanded={menu}
          title={t('docks.open.title')}
          data-usage="panel:openMenu"
          data-testid="dock-open"
          onClick={() => setMenu(!menu)}
        >
          <img className="brand-mark" src={`${import.meta.env.BASE_URL}brand/icon.svg`} alt="3DHeat" draggable={false} />
          <span>{t('docks.open')}</span>
          <Icon name="chevron" size={14} />
        </button>
        {menu && <OpenMenu engine={engine} button={button} onClose={() => setMenu(false)} />}
      </div>
      <WorkspaceBar short />
      <span className="dock-space" />
      <GamesButton className="dock-together dock-games" />
      <button type="button" className="dock-find" data-usage="panel:palette" data-testid="dock-find" title={`${t('shell.palette.title')} (${keyText('palette')})`} onClick={() => useShell.getState().setPalette(true)}>
        <Icon name="search" size={15} />
        <span className="dock-long">{t('docks.find')}</span>
        <span className="dock-short">{t('docks.findShort')}</span>
        <kbd>{keyText('palette')?.split(' / ')[0]}</kbd>
      </button>
      <Together />
      <ReportsButton className="dock-help" />
      <button type="button" className={`ghost icon-btn dock-help${sheet ? ' on' : ''}`} aria-label={t('docks.help')} title={`${t('docks.help')} (${keyText('sheet')?.split(' / ')[0]})`} aria-pressed={sheet} data-usage="panel:sheet" onClick={() => useShell.getState().setSheet(!sheet)}>
        <Icon name="help" size={17} />
      </button>
    </header>
  );
}

/** Watch together: opens the session's panel; in a session who is there, how the line is, and who waits for an answer. */
function Together() {
  useLang();
  const state = useSessionStore((s) => s.state);
  const tries = useSessionStore((s) => s.tries);
  const panel = useSessionStore((s) => s.panel);
  const here = useSessionStore((s) => s.members.filter((m) => m.connected).length);
  const asks = useSessionStore((s) => s.waiting.length + s.looks.length);
  const label = `${t('session.title')}: ${connLabel(state, tries)}`;
  return (
    <button type="button" className={`dock-together ${state}${panel ? ' on' : ''}`} aria-expanded={panel} title={label} data-testid="session-button" data-usage="panel:session" onClick={() => useSessionStore.getState().setPanel(!panel)}>
      <Icon name="people" size={16} />
      <span className="dock-long">{t('docks.together')}</span>
      <span className="dock-short">{t('docks.togetherShort')}</span>
      {state === 'joined' && here > 1 && <span className="dock-count">{here}</span>}
      {state !== 'off' && <span className="session-btn-dot" aria-hidden="true" />}
      {asks > 0 && <span className="session-btn-count">{asks}</span>}
    </button>
  );
}
