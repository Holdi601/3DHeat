/**
 * Over the view, when only part of the files was loaded for what one wanted to
 * see (`data/purpose.ts`): what is shown, and one button for the whole of it.
 * With everything loaded there is no line; the other ways to see the same
 * files are in the window "Data, map, memory" then (PurposeChoice.tsx).
 */

import { useState } from 'react';
import { create } from 'zustand';
import type { PickedFile } from '../../data/filePick';
import type { PurposeId, PurposeOffer } from '../../data/purpose';
import { t, useLang } from '../../i18n';
import { useStore } from '../../state/store';
import { filesOnScreen, switchPurpose } from '../panels/purposeActions';
import { Icon } from '../shell/Icon';

export interface PurposeNow {
  current: PurposeId | null;
  offers: readonly PurposeOffer[];
  files: readonly PickedFile[];
}

/** What the data panel loaded, and for what (SourcePanel.tsx). */
export const usePurposeNow = create<PurposeNow>(() => ({ current: null, offers: [], files: [] }));

/** What the button shows: everything, when what is on screen is less and the files have it. */
export const insteadOf = (p: Pick<PurposeNow, 'current' | 'offers'>): PurposeId | null =>
  p.current && p.current !== 'everything' && p.offers.some((o) => o.id === 'everything' && o.offered) ? 'everything' : null;

export function PurposeLine() {
  useLang();
  const now = usePurposeNow();
  const dataset = useStore((s) => s.dataset);
  const loading = useStore((s) => s.load.active);
  // Put away for what is loaded now, not for good.
  const [hidden, setHidden] = useState<object | null>(null);
  const other = insteadOf(now);
  if (!other || !dataset || hidden === dataset) return null;
  return (
    <div className="purpose-line" role="status" data-testid="purpose-line">
      <span>{t('purpose.showing', { what: t(`purpose.${now.current}.label`) })}</span>
      <button type="button" disabled={loading} title={t('purpose.switchTitle')} onClick={() => void switchPurpose(other, filesOnScreen(now.files))}>
        {t('docks.purpose.instead', { what: t(`purpose.${other}.label`) })}
      </button>
      <button type="button" className="ghost" aria-label={t('shell.close')} title={t('shell.close')} onClick={() => setHidden(dataset)}>
        <Icon name="close" size={13} />
      </button>
    </div>
  );
}
