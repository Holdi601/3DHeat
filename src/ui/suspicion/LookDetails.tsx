/**
 * What opens under a finding that a player is worth a look (`src/suspicion/toInsights.ts`): the way to the moments
 * themselves, in "Suspicious play", where each one says why it was picked and what else explains it.
 */

import { t } from '../../i18n';
import type { Insight } from '../../insights/types';
import { useSuspicion } from '../../suspicion/client';
import { openSection } from '../shell/sections';

export function LookDetails({ ins }: { ins: Insight }) {
  const player = useSuspicion((s) => s.scored?.players.find((p) => p.name === ins.subject.person)?.key ?? null);
  const open = () => {
    useSuspicion.getState().set({ player, situation: null, explain: null });
    openSection('suspicion.title');
  };
  return (
    <div className="ins-details">
      <p className="hint">{t('insights.suspicion.kept')}</p>
      {player && (
        <button type="button" data-sus="from-finding" onClick={open}>
          {t('insights.suspicion.open')}
        </button>
      )}
    </div>
  );
}
