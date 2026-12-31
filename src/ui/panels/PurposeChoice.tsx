/**
 * Loading for a purpose (`data/purpose.ts`), as the user sees it: on the load
 * card, "What do you want to see?" with the views the files can give; when
 * even that is too much, the choice of one map; and once loaded, a switch to
 * another view of the same files that lets go of the current one first.
 */

import { useState } from 'react';
import { t, useLang } from '../../i18n';
import type { PurposeId, PurposeOffer } from '../../data/purpose';
import { usePurpose } from '../../state/purpose';
import { useMatchSubset } from '../../state/matchSubset';
import { useStore } from '../../state/store';
import { useHitMass } from '../../vehicle/mass/client';
import { usePersonHits } from '../../person/client';
import type { PickedFile } from '../../data/filePick';
import type { PendingLoad } from '../../state/pendingLoad';
import { filesOnScreen, switchPurpose } from './purposeActions';

/**
 * One match that fits is simply loaded: the question is there to fit many
 * matches in memory, so it waits behind one line. Asked at once for several
 * matches, for one too big to load whole, and where a part is chosen already.
 */
export function askLater(p: Pick<PendingLoad, 'matches' | 'matchesOf' | 'verdict' | 'stride' | 'hits'>, chosen: PurposeId): boolean {
  return p.matches === 1 && p.matchesOf == null && (p.verdict === null || p.verdict === 'fits') && p.stride <= 1 && !p.hits && chosen === 'everything';
}

/** The card's question: one choice per view the files offer; `later` keeps it behind one line until it is wanted. */
export function PurposeList({ offers, later = false }: { offers: readonly PurposeOffer[]; later?: boolean }) {
  useLang();
  const chosen = usePurpose((s) => s.chosen);
  const set = usePurpose((s) => s.set);
  const shown = offers.filter((o) => o.offered);
  const [opened, setOpened] = useState(false);
  if (shown.length < 2) return null;
  if (later && !opened)
    return (
      <button type="button" className="link" aria-expanded={false} onClick={() => setOpened(true)} data-testid="purpose-open">
        {t('purpose.onlyPart')}
      </button>
    );
  return (
    <div className="load-card-whole load-card-purpose" role="radiogroup" aria-label={t('purpose.title')} data-testid="purpose-list">
      <b>{t('purpose.title')}</b>
      {shown.map((o) => (
        <label key={o.id} className={chosen === o.id ? 'on' : ''}>
          <input type="radio" name="load-card-purpose" checked={chosen === o.id} onChange={() => set({ chosen: o.id })} data-testid={`purpose-${o.id}`} />
          <span>
            <b>{t(`purpose.${o.id}.label`)}</b>
            <br />
            <small>{t(`purpose.${o.id}.hint`)}</small>
          </span>
        </label>
      ))}
      <small>{t('purpose.hint')}</small>
    </div>
  );
}

/** Still too much after the purpose: the matches of one map only (the whole-matches choice's map filter). */
export function MapChoice({ maps }: { maps: readonly [string, number][] }) {
  useLang();
  const map = useMatchSubset((s) => s.choice.filter.map);
  if (maps.length < 2) return null;
  const choose = (m: string) => {
    const st = useMatchSubset.getState();
    st.patchChoice({ filter: { ...st.choice.filter, map: m } });
    if (m && st.mode !== 'whole') st.setMode('whole');
  };
  return (
    <label className="load-card-map" data-testid="purpose-map">
      <span>{t('purpose.whichMap')}</span>
      <select value={map} onChange={(e) => choose(e.target.value)}>
        <option value="">{t('purpose.anyMap')}</option>
        {maps.map(([m, n]) => (
          <option key={m} value={m}>
            {t('purpose.mapCount', { map: m, count: n })}
          </option>
        ))}
      </select>
    </label>
  );
}

/**
 * Once something is loaded: what it shows and the other views of the same files, one click each.
 * `current` is what is on screen (the hit analysis passes its own), `files` the rows' pick.
 */
export function PurposeSwitch({ current, offers, files }: { current: PurposeId | null; offers: readonly PurposeOffer[]; files: readonly PickedFile[] }) {
  useLang();
  const loading = useStore((s) => s.load.active);
  const hitsRunning = useHitMass((s) => !!s.stats?.running);
  const personRunning = usePersonHits((s) => !!s.stats?.running);
  if (!current) return null;
  const others = offers.filter((o) => o.offered && o.id !== current);
  if (!others.length) return null;
  const busy = loading || hitsRunning || personRunning;
  return (
    <div className="purpose-switch" data-testid="purpose-switch">
      <span>{t('purpose.showing', { what: t(`purpose.${current}.label`) })}</span>
      <span className="hint">{t('purpose.switchTo')}</span>
      <div className="row wrap">
        {others.map((o) => (
          <button key={o.id} disabled={busy} title={t('purpose.switchTitle')} onClick={() => void switchPurpose(o.id, filesOnScreen(files))} data-testid={`purpose-switch-${o.id}`}>
            {t(`purpose.${o.id}.label`)}
          </button>
        ))}
      </div>
    </div>
  );
}
