import { useMemo } from 'react';
import { int, t } from '../../i18n';
import { isDraw } from '../../match/matchDoc';
import { matchRounds, roundsOf, stepRound, type Round } from '../../match/rounds';
import { useMatchStore } from '../../state/matchStore';
import { useStore } from '../../state/store';
import { comboText, shortcut } from '../shell/shortcuts';

/**
 * The rounds of the match being replayed, where the data's sessions are its
 * rounds (CS2, Rainbow Six Siege): which round plays, the one before and
 * after, every round of the match to click, and the keys for it (FB12-M5: a
 * first-time user could not find how to go to the next round; the rounds were
 * a "Session" list sorted by rows).
 */

/** Play a round: its session, the playhead at its start, and its line in the match panel. */
export function playRound(r: Round): void {
  const s = useStore.getState();
  const d = s.dataset;
  s.patchTeam({ session: r.session });
  if (d?.sessionStart) s.seek(d.sessionStart[r.session]);
  // The scoreboard's round detail follows the round played, where the match's summary is loaded.
  const ms = useMatchStore.getState();
  if (ms.docs.some((doc) => doc.match === r.match && doc.rounds.some((x) => x.number === r.number))) ms.setRound(r.number);
}

/** Go `step` rounds on (back for a negative step) in the match played; false when there is none that way. */
export function stepPlayedRound(step: number): boolean {
  const s = useStore.getState();
  const rounds = s.dataset ? roundsOf(s.dataset) : null;
  if (!rounds) return false;
  const next = stepRound(rounds, s.team.session, step);
  if (!next) return false;
  playRound(next);
  return true;
}

/** A shortcut's first combo as text, "Shift+PgDn". */
function keyOf(id: string): string {
  const k = shortcut(id)?.keys[0];
  return k ? comboText(k) : '';
}

function useRounds() {
  const dataset = useStore((s) => s.dataset);
  const session = useStore((s) => s.team.session);
  const rounds = useMemo(() => (dataset ? roundsOf(dataset) : null), [dataset]);
  const list = useMemo(() => (rounds ? matchRounds(rounds, session) : []), [rounds, session]);
  const now = list.find((r) => r.session === session) ?? null;
  return { rounds, session, list, now };
}

/** The sidebar's round picker: the round played, previous and next, and the match's rounds as a strip. */
export function RoundPicker() {
  const { rounds, session, list, now } = useRounds();
  const docs = useMatchStore((s) => s.docs);
  if (!rounds || !list.length) return null;
  const doc = docs.find((d) => d.match === list[0].match) ?? null;
  const prev = stepRound(rounds, session, -1);
  const next = stepRound(rounds, session, 1);
  return (
    <div className="field round-picker" data-testid="round-picker">
      <div className="label">
        <span>{t('match.rounds.title')}</span>
        <span className="value" data-testid="round-now">
          {now ? t('match.rounds.of', { round: int(now.number), count: list.length }) : t('match.rounds.none')}
        </span>
      </div>
      <div className="row" style={{ gap: 6 }}>
        <button data-testid="round-prev" disabled={!prev} onClick={() => prev && playRound(prev)} title={t('match.rounds.prevTitle', { key: keyOf('prevRound') })}>
          ◀ {t('match.rounds.prev')}
        </button>
        <button data-testid="round-next" className="primary" disabled={!next} onClick={() => next && playRound(next)} title={t('match.rounds.nextTitle', { key: keyOf('nextRound') })}>
          {t('match.rounds.next')} ▶
        </button>
      </div>
      <div className="round-strip" style={{ marginTop: 6 }}>
        {list.map((r) => {
          const played = doc?.rounds.find((x) => x.number === r.number);
          const won = played ? (isDraw(played) ? ' draw' : ` win-${played.winner}`) : '';
          return (
            <button
              key={r.session}
              data-round={r.number}
              className={`round-cell${won}${r.session === session ? ' on' : ''}`}
              title={t('match.rounds.cellTitle', { round: int(r.number) })}
              onClick={() => playRound(r)}
            >
              <span className="n">{int(r.number)}</span>
            </button>
          );
        })}
      </div>
      <div className="hint">{t('match.rounds.keys', { prev: keyOf('prevRound'), next: keyOf('nextRound') })}</div>
    </div>
  );
}

/** The timeline's round stepper in the figure replay: "◀ Round 5 of 24 ▶", always in sight. */
export function RoundStepper() {
  const { rounds, session, list, now } = useRounds();
  const mode = useStore((s) => s.mode);
  if (mode !== 'team' || !rounds || list.length < 2) return null;
  const prev = stepRound(rounds, session, -1);
  const next = stepRound(rounds, session, 1);
  return (
    <span className="round-stepper" data-testid="round-stepper">
      <button disabled={!prev} onClick={() => prev && playRound(prev)} title={t('match.rounds.prevTitle', { key: keyOf('prevRound') })} aria-label={t('match.rounds.prev')}>
        ◀
      </button>
      <span className="round-stepper-now">{now ? t('match.rounds.of', { round: int(now.number), count: list.length }) : t('match.rounds.none')}</span>
      <button disabled={!next} onClick={() => next && playRound(next)} title={t('match.rounds.nextTitle', { key: keyOf('nextRound') })} aria-label={t('match.rounds.next')}>
        ▶
      </button>
    </span>
  );
}
