/**
 * "Find a setting" on top of a Display page: every line of the page's sections that has the words typed, folded
 * ones and those under "More settings" too, each with the part it is in. A click opens that part and shows the
 * line. A word that fits nothing says so and names the search of the whole program.
 */

import { useMemo, useState } from 'react';
import { int, t, useLang } from '../../i18n';
import { pageSettings, reveal } from '../shell/commands';
import { Icon } from '../shell/Icon';
import type { Workspace } from '../shell/keys';
import { keyText } from '../shell/shortcuts';
import { CloseX } from '../shell/wayBack';
import type { Page } from './pages';

/** Whether a section is drawn on this page now. */
const onPageNow = (page: Page) => (section: string) =>
  [...document.querySelectorAll<HTMLElement>('.section[data-section]')].some((s) => s.dataset.section === section && s.dataset.page === page);

export function FindSetting({ tab, page }: { tab: Workspace; page: Page }) {
  useLang();
  const [words, setWords] = useState('');
  const found = useMemo(() => (words.trim() ? pageSettings(tab, words, onPageNow(page)) : []), [tab, page, words]);
  const clear = () => setWords('');
  return (
    <div className="dock-page-bar dock-find" style={{ order: -1 }} data-testid="find-setting">
      <label className="dock-find-box">
        <Icon name="search" size={14} />
        <input
          type="search"
          value={words}
          placeholder={t('docks.find.placeholder')}
          aria-label={t('docks.find.placeholder')}
          data-usage="page:find"
          onChange={(e) => setWords(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && words) {
              e.stopPropagation();
              clear();
            }
            if (e.key === 'Enter' && found[0]) void go(tab, found[0], clear);
          }}
        />
        {words && <CloseX way="find-setting" onClose={clear} />}
      </label>
      {words.trim() !== '' && (
        <div className="dock-find-list" role="listbox" aria-label={t('docks.find.placeholder')} data-testid="find-setting-list">
          {found.map((f) => (
            <button key={`${f.part}|${f.label}`} type="button" role="option" aria-selected={false} data-usage="page:findGo" onClick={() => void go(tab, f, clear)}>
              <span>{f.label}</span>
              <small>{f.part}</small>
            </button>
          ))}
          {!found.length && <p className="hint">{t('docks.find.none', { key: keyText('palette') })}</p>}
          {found.length >= 40 && <p className="hint">{t('docks.find.more', { count: int(found.length) })}</p>}
        </div>
      )}
    </div>
  );
}

async function go(tab: Workspace, f: { path: string[]; key: string }, clear: () => void): Promise<void> {
  clear();
  await reveal({ tab, path: f.path, label: f.key });
}
