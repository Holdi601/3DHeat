import { useState } from 'react';
import { int, t } from '../../i18n';
import { askQuestion, questionsFor, type Answer, type QuestionId } from './youQuestions';
import { CommandError } from '../../commands/types';
import { refusalText } from '../assistant/stepText';
import { rowsOf, sameData } from '../../state/lineage';
import { meGame, meIn, useMe } from '../../state/meStore';
import { useReplayStore } from '../../state/replayStore';
import { useStore } from '../../state/store';
import { useEngine } from '../EngineContext';
import { useRowsDataset } from '../replay/hooks';
import { selectAndFollow } from '../replay/ReplayOverlay';
import { onlyShown, setOnly } from '../replay/UnitList';
import { personAt, unitsSteps } from '../replay/units';
import { useSoon } from '../useSoon';
import type { Dataset } from '../../state/types';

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
  if (!u || !dataset) return null;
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
      <YouQuestions name={u.name} dataset={dataset} />
    </div>
  );
}

/** The quick questions and the sentence of the last answer (`youQuestions.ts`). */
export function YouQuestions({ name, dataset }: { name: string; dataset: Dataset }) {
  const [busy, setBusy] = useState<QuestionId | null>(null);
  const [said, setAnswer] = useState<((Answer | { error: string }) & { of: Dataset }) | null>(null);
  // Counted in the data it was asked of: it says nothing about another file.
  const answer = said && sameData(said.of, dataset) ? said : null;
  const ask = (id: QuestionId) => {
    setBusy(id);
    setAnswer(null);
    askQuestion(id, name)
      .then(
        (a) => setAnswer({ ...a, of: dataset }),
        (e: unknown) => setAnswer({ error: e instanceof CommandError ? refusalText(e) : e instanceof Error ? e.message : String(e), of: dataset }),
      )
      .finally(() => setBusy(null));
  };
  return (
    <>
      <div className="you-questions" role="group" aria-label={t('replay.me.questions')}>
        {questionsFor(dataset).map((q) => (
          <button key={q} type="button" className={`small${busy === q ? ' busy' : ''}`} disabled={!!busy} data-usage={`you:q.${q}`} data-testid={`you-q-${q}`} onClick={() => ask(q)}>
            {t(`replay.me.q.${q}`)}
          </button>
        ))}
      </div>
      {answer && (
        <p className={`you-answer${'error' in answer ? ' bad' : ''}`} role="status" data-testid="you-answer">
          {'error' in answer ? answer.error : t(`replay.me.a.${answer.key}`, Object.fromEntries(Object.entries(answer.values ?? {}).map(([k, v]) => [k, typeof v === 'number' ? int(v) : v])))}
        </p>
      )}
    </>
  );
}

/**
 * The same questions first on Filter while no filter is on (DESIGN.md R3-2), on Heatmap and Match, once the data knows
 * who you are. A question sets a filter: the block stays until the page is left, with its answer.
 */
export function YouFilterQuestions() {
  const dataset = useRowsDataset();
  const me = useMe((s) => meIn(s, meGame(dataset)));
  const none = useStore((s) => s.filters.length === 0);
  const [stay, setStay] = useState(false);
  if (!dataset || !me || !dataset.personLabels.includes(me) || (!none && !stay)) return null;
  return (
    <div className="dock-page-bar you-head" style={{ order: -1 }} role="group" aria-label={t('replay.me.questions')} data-testid="you-filter" onClickCapture={() => setStay(true)}>
      <span className="unit-me">{t('replay.me.you')}</span>
      <b title={me}>{me}</b>
      <YouQuestions name={me} dataset={dataset} />
    </div>
  );
}
