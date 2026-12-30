import { t } from '../../i18n';
import { rowsOf } from '../../state/lineage';
import { meGame, meIn, useMe } from '../../state/meStore';
import { useReplayStore } from '../../state/replayStore';
import { useStore } from '../../state/store';
import { useEngine } from '../EngineContext';
import { useRowsDataset } from '../replay/hooks';
import { selectAndFollow } from '../replay/ReplayOverlay';
import { onlyShown, setOnly } from '../replay/UnitList';
import { personAt, unitsSteps } from '../replay/units';
import { openSection } from '../shell/sections';
import { useSoon } from '../useSoon';

/**
 * "You", at the top of the Match list (DESIGN.md R3-2, first version): once the data knows who you are (the replay's
 * recording player, or "This is me" on a card), the one place for your own: follow you, only you, and what stands out.
 */
export function YouHead() {
  const engine = useEngine();
  const dataset = useRowsDataset();
  const me = useMe((s) => meIn(s, meGame(dataset)));
  // The unit list's own index (cached per data): nothing counted again.
  const index = useSoon(unitsSteps, dataset && me ? rowsOf(dataset) : null) ?? null;
  const filters = useStore((s) => s.filters);
  const followed = useReplayStore((s) => s.followUnit);
  const u = me ? index?.units.find((x) => x.kind === 'player' && x.name === me) : undefined;
  if (!u) return null;
  const only = onlyShown(filters, u.persons);
  return (
    <div className="dock-page-bar you-head" style={{ order: -1 }} role="group" aria-label={t('replay.me.head')} data-testid="you-head">
      <span className="unit-me">{t('replay.me.you')}</span>
      <b title={u.name}>{u.name}</b>
      <button
        type="button"
        className={followed === u.key ? 'on' : ''}
        aria-pressed={followed === u.key}
        data-usage="you:follow"
        onClick={() => (followed === u.key ? useReplayStore.getState().stopFollow() : selectAndFollow(u, personAt(u, engine?.live.playhead ?? 0)))}
      >
        {t('replay.me.follow')}
      </button>
      <button type="button" className={only ? 'on' : ''} aria-pressed={only} data-usage="you:only" onClick={() => setOnly(u.persons)}>
        {t('replay.me.only')}
      </button>
      <button
        type="button"
        data-usage="you:standsOut"
        onClick={() => {
          openSection('insights.title');
          requestAnimationFrame(() => document.querySelector('[data-section="insights.title"]')?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
        }}
      >
        {t('replay.me.standsOut')}
      </button>
    </div>
  );
}
