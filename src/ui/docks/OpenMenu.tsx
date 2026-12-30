/**
 * The "Open" menu of the top bar: opening something, the map and the games,
 * keeping and sharing, the settings, and what was open lately. It has no list
 * of its own: the ways to open are `openCommands`, the recent matches the
 * Library's newest (none without a Library behind the page).
 */

import { useEffect, useRef, useState, type RefObject } from 'react';
import { t } from '../../i18n';
import { lib, type Item } from '../../library/api';
import { date, gameName } from '../../library/games';
import { openItems } from '../../library/open';
import type { Engine } from '../../render/engine';
import { downloadSession } from '../../session/sessionFile';
import { openSample } from '../panels/OpenData';
import { Icon, type IconName } from '../shell/Icon';
import { openCommands, type OpenId } from '../shell/openCommands';
import { keyText } from '../shell/shortcuts';
import { useShell } from '../shell/shellStore';
import { useWayBack } from '../shell/wayBack';

/** The left column: its groups in order, each entry one of the ways to open. */
export const OPEN_GROUPS: Array<{ title: string; ids: OpenId[] }> = [
  { title: 'docks.open', ids: ['files', 'folder', 'library', 'session', 'live'] },
  { title: 'docks.menu.map', ids: ['window', 'games', 'extractors', 'mass'] },
  // "Watch together" is not repeated here: it has its own button in the top bar (DESIGN.md R3-17). Saving the session stays.
  { title: 'docks.menu.share', ids: [] },
];

/** Ways to open that the menu leaves to the top bar. */
export const IN_TOP_BAR: readonly OpenId[] = ['together'];

/** What a way to open is for, under its name. */
const ABOUT: Partial<Record<OpenId, string>> = {
  files: 'docks.menu.filesAbout',
  folder: 'docks.menu.folderAbout',
  library: 'docks.menu.libraryAbout',
  session: 'docks.menu.sessionAbout',
  window: 'docks.dw.about',
  games: 'docks.menu.gamesAbout',
  extractors: 'docks.menu.extractorsAbout',
  mass: 'docks.menu.massAbout',
};

/** How many recent matches are listed. */
const RECENT = 6;

export function OpenMenu({ engine, button, onClose }: { engine: Engine | null; button: RefObject<HTMLElement | null>; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [items, setItems] = useState<Item[]>([]);
  useEffect(() => {
    let gone = false;
    lib.items({ kind: ['replay', 'match'] }, 'started', true, 0, RECENT).then(
      (r) => !gone && setItems(r.items),
      () => undefined,
    );
    return () => void (gone = true);
  }, []);
  useWayBack('open-menu', () => {
    onClose();
    button.current?.focus();
  });
  useEffect(() => {
    box.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true });
    const away = (e: PointerEvent) => {
      const n = e.target as Node;
      if (!box.current?.contains(n) && !button.current?.contains(n)) onClose();
    };
    // Ahead of the view's keys: no letter does something behind an open menu, Esc closes only the menu.
    const key = (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const all = [...(box.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])];
        const i = all.indexOf(document.activeElement as HTMLButtonElement);
        all[(i + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus();
      } else if (e.ctrlKey || e.altKey || e.metaKey || e.key.length > 1) return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('pointerdown', away);
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('pointerdown', away);
      window.removeEventListener('keydown', key, true);
    };
  }, [button, onClose]);

  const commands = openCommands(engine);
  const entry = (key: string, icon: IconName, label: string, run: () => void, o: { about?: string; keys?: string; title?: string; disabled?: boolean } = {}) => (
    <button
      key={key}
      type="button"
      role="menuitem"
      className="dock-item"
      disabled={o.disabled}
      title={o.title}
      data-usage={`open:${key}`}
      data-testid={`open-${key}`}
      onClick={() => {
        onClose();
        run();
      }}
    >
      <Icon name={icon} size={17} />
      <span>
        <span>{label}</span>
        {o.about && <span className="dock-about">{o.about}</span>}
      </span>
      {o.keys && <kbd>{o.keys}</kbd>}
    </button>
  );
  const command = (id: OpenId) => {
    const c = commands.find((x) => x.id === id);
    const about = ABOUT[id];
    return c && entry(id, c.icon, id === 'together' ? t('docks.together') : c.label, () => void c.run(), { about: about && t(about), keys: c.keys, title: c.title, disabled: c.disabled });
  };
  const recent = commands.filter((c) => c.recent);
  return (
    <div className="dock-menu" role="menu" aria-label={t('docks.open')} ref={box} data-testid="open-menu">
      <div className="dock-menu-col">
        {OPEN_GROUPS.map((g) => (
          <div key={g.title} role="group" aria-label={t(g.title)}>
            <h3>{t(g.title)}</h3>
            {g.ids.map(command)}
            {g.title === 'docks.menu.share' && entry('saveSession', 'save', t('docks.menu.save'), () => void downloadSession(engine, false), { about: t('docks.menu.saveAbout') })}
          </div>
        ))}
        <div role="group" aria-label={t('shell.settings.title')} className="dock-menu-last">
          {entry('settings', 'settings', t('shell.settings.title'), () => useShell.getState().setSettings(true), { about: t('docks.menu.settingsAbout'), keys: keyText('settings') })}
          {/* The sample at the foot of this column: in the recent list it read like one of the user's matches (DESIGN.md R3-17). */}
          {entry('sample', 'play', t('docks.menu.sample'), openSample, { title: t('app.empty.start.sampleTitle') })}
        </div>
      </div>
      <div className="dock-menu-col">
        <h3>{t('docks.menu.recent')}</h3>
        {recent.map((c) => entry(c.id, c.icon, c.label, () => void c.run(), { title: c.title, disabled: c.disabled }))}
        {items.map((it) => entry(`item${it.id}`, 'match', it.title ?? it.name, () => void openItems([it.id]), { about: itemLine(it), disabled: it.missing }))}
        {!recent.length && !items.length && <p className="dock-none">{t('docks.menu.none')}</p>}
      </div>
    </div>
  );
}

/** Where and when: the map, the mode and the day, or the game while the map is not known. */
export function itemLine(it: Pick<Item, 'map' | 'mode' | 'game' | 'started'>): string {
  const where = [it.map, it.mode].filter(Boolean).join(' › ') || gameName(it.game);
  return [where, it.started ? date(it.started, false) : ''].filter(Boolean).join(' · ');
}
