/** The one line under a level that does not say which way round it lies, where the laps or the data on it cannot tell either (`state/levelFit.ts`): a button turns it, and turns it back. */

import { gameName } from '../../data/gameIds';
import { t } from '../../i18n';
import { turnAsked, useLevelFit } from '../../state/levelFit';
import { useStore } from '../../state/store';

export function LevelTurnHint() {
  const ask = useLevelFit((s) => s.ask);
  const vertices = useStore((s) => (s.level?.kind === 'model' ? s.level.vertices : null));
  if (!ask || ask.vertices !== vertices) return null;
  return (
    <div className="hint" data-testid="level-turn">
      {ask.by.turn ? t('heat.levelPanel.turn.done') : t('heat.levelPanel.turn.ask', { game: gameName(ask.game) ?? '' })}{' '}
      <button className="link" onClick={turnAsked}>
        {ask.by.turn ? t('heat.levelPanel.turn.back') : t('heat.levelPanel.turn.do')}
      </button>
    </div>
  );
}
