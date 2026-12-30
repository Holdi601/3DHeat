/**
 * The settings of the docks: a full page (FullPage.tsx) with the groups at the
 * left and every setting under its group. What belongs to the picture is on
 * the inspector's pages beside the view, not here.
 */

import { useLayoutEffect, useRef, useState } from 'react';
import { t, useLang } from '../../i18n';
import { keyText } from '../shell/shortcuts';
import { Setting, type SettingId } from '../shell/settings';
import { useShell } from '../shell/shellStore';
import { FullPage } from './FullPage';

/** Every setting once (settings.test.tsx); `keys` has the key overview's button instead. */
export const SETTINGS_GROUPS: { id: string; settings: SettingId[] }[] = [
  { id: 'general', settings: ['language', 'units', 'restore', 'maps', 'library'] },
  { id: 'look', settings: ['theme', 'layout', 'motion', 'tint'] },
  { id: 'keys', settings: [] },
  { id: 'speed', settings: ['detail', 'distance', 'native'] },
  { id: 'updates', settings: ['update'] },
  { id: 'aboutApp', settings: ['usage', 'crash', 'devTools'] },
];

export function SettingsPage() {
  useLang();
  const open = useShell((s) => s.settings);
  return open ? <Page /> : null;
}

function Page() {
  const page = useRef<HTMLDivElement>(null);
  const [words, setWords] = useState('');
  const [at, setAt] = useState(SETTINGS_GROUPS[0].id);
  const [none, setNone] = useState(false);
  const close = () => useShell.getState().setSettings(false);
  // By the words on show, whatever a row is made of: a setting is found by its label, its hint or its choices.
  useLayoutEffect(() => {
    let any = false;
    const w = words.trim().toLowerCase();
    for (const g of page.current?.querySelectorAll<HTMLElement>('section') ?? []) {
      let left = false;
      const group = g.getAttribute('aria-label')?.toLowerCase().includes(w);
      for (const r of g.querySelectorAll<HTMLElement>('[data-setting]')) {
        const hints = [...r.querySelectorAll('[title]')].map((e) => e.getAttribute('title'));
        r.hidden = !group && !`${r.textContent} ${hints.join(' ')}`.toLowerCase().includes(w);
        left ||= !r.hidden;
      }
      g.hidden = !left;
      any ||= left;
    }
    setNone(!any);
  }, [words]);
  return (
    <FullPage
      id="settings"
      title={t('shell.settings.title')}
      about={t('docks.settings.about')}
      onBack={close}
      side={
        <>
          <input type="search" value={words} placeholder={t('docks.settings.find')} aria-label={t('docks.settings.find')} data-testid="settings-find" onChange={(e) => setWords(e.target.value)} />
          <nav aria-label={t('shell.settings.title')}>
            {SETTINGS_GROUPS.map((g) => (
              <button
                key={g.id}
                type="button"
                className={!words && at === g.id ? 'on' : ''}
                onClick={() => {
                  setWords('');
                  setAt(g.id);
                  requestAnimationFrame(() => page.current?.querySelector(`[data-group="${g.id}"]`)?.scrollIntoView({ block: 'start' }));
                }}
              >
                {t(`docks.settings.${g.id}`)}
              </button>
            ))}
          </nav>
        </>
      }
    >
      <div className="full-settings" ref={page}>
        {SETTINGS_GROUPS.map((g) => (
          <section key={g.id} data-group={g.id} className={!words && at === g.id ? 'on' : ''} aria-label={t(`docks.settings.${g.id}`)}>
            <h3>{t(`docks.settings.${g.id}`)}</h3>
            {g.settings.map((id) => (
              <div key={id} data-setting={id}>
                <Setting id={id} onOpen={close} />
              </div>
            ))}
            {g.id === 'keys' && (
              <div data-setting="keys">
                <div className="settings-row">
                  <span>{t('docks.settings.keysAbout')}</span>
                  <button type="button" onClick={() => useShell.getState().setSheet(true)}>
                    {t('docks.settings.keysOpen')} <kbd>{keyText('sheet')?.split(' / ')[0]}</kbd>
                  </button>
                </div>
              </div>
            )}
          </section>
        ))}
        {none && <p className="hint">{t('docks.settings.none')}</p>}
      </div>
    </FullPage>
  );
}
