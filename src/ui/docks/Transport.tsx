/**
 * The bottom bar of the docks on Heatmap and Match: play beside the round and
 * its arrows, the time, the next event of a kind, a bookmark, the speed, and
 * how much of the time played is on the picture ("Showing"). What is needed
 * now and then (the tail's length, a speed of one's own, looping) is behind
 * one button. The scrubber,
 * the clock and the strip of rounds are the classic time bar's own
 * (ui/Timeline.tsx, ui/match/Rounds.tsx); the time is written by the frame,
 * nothing here draws again while it runs.
 */

import { useCallback, useState } from 'react';
import { int, num, t, useLang } from '../../i18n';
import { useStore, type TimelineSettings } from '../../state/store';
import { RoundBar, RoundButton } from '../match/Rounds';
import { Icon } from '../shell/Icon';
import { keyText, runShortcut } from '../shell/shortcuts';
import { spanOf, spanRound } from '../../state/timeSpan';
import { useEngine } from '../EngineContext';
import { ChartsButton } from '../chartsBar/ChartsBar';
import { SpanBar, setSpan, spanText } from './SpanBar';
import { Clock, Scrub, SpeedControl, TimeSettings, usePlaySpan } from '../Timeline';
import { CloseX } from '../shell/wayBack';
import { BookmarkButton, EventJump, setSpeed, SpeedStepper, useJumpShown, usePopover } from './TimeParts';

/** What of the time is on the picture. */
export type Showing = 'whole' | 'upToNow' | 'last' | 'instant' | 'span';
export const SHOWING: Showing[] = ['whole', 'upToNow', 'last', 'instant', 'span'];

/** "Showing" is the time bar's mode and its history in one. */
export function showingOf(tl: Pick<TimelineSettings, 'mode' | 'window' | 'span'>): Showing {
  if (tl.mode === 'all') return 'whole';
  if (spanOf(tl)) return 'span';
  return tl.window === 'cumulative' ? 'upToNow' : tl.window === 'fixed' ? 'last' : 'instant';
}

export function patchFor(s: Exclude<Showing, 'span'>): Partial<Pick<TimelineSettings, 'mode' | 'window'>> {
  if (s === 'whole') return { mode: 'all' };
  return { mode: 'play', window: s === 'upToNow' ? 'cumulative' : s === 'last' ? 'fixed' : 'lifetime' };
}

export function Transport() {
  useLang();
  const at = usePlaySpan();
  const tl = useStore((s) => s.timeline);
  const { setPlaying, patchTimeline, seek } = useStore.getState();
  const { dataset, mode, rounds, round, range, hasTime } = at;
  // The figures always stand at one time: only a heat can be of the whole.
  const heat = mode !== 'team';
  const whole = heat && at.isAll;
  const [more, setMore] = useState(false);
  const playing = tl.playing && !tl.reverse;
  const now = showingOf(tl);
  const span = spanOf(tl);
  const engine = useEngine();

  const play = () => {
    if (playing) return setPlaying(false);
    // From the whole at once the picture is built up along the match, from its start.
    if (at.isAll) {
      patchTimeline({ mode: 'play', window: 'cumulative', reverse: false });
      if (heat) seek(range[0]);
    } else patchTimeline({ reverse: false });
    // A span is played from its start.
    const head = engine?.live.playhead ?? tl.playhead;
    if (heat && span && !(head >= span[0] && head < span[1])) seek(span[0]);
    setPlaying(true);
  };
  const show = (s: Showing) => {
    if (s === 'span') {
      // A quarter of the length round where the time stands; the one there stays.
      if (now !== 'span') setSpan(spanRound(whole ? (range[0] + range[1]) / 2 : (engine?.live.playhead ?? tl.playhead), range));
      return;
    }
    patchTimeline(patchFor(s));
    if (s === 'whole') setPlaying(false);
  };
  const word = (s: Showing) => (s === 'span' && span ? spanText(span, range) : s === 'last' ? t('docks.time.last', { s: num(tl.windowSeconds, tl.windowSeconds < 10 ? 1 : 0) }) : t(`docks.time.${s}`));
  const jump = useJumpShown(!whole && hasTime);
  const back = tl.playing && !!tl.reverse;

  return (
    <>
      <RoundBar />
      <Scrub {...at} stops={jump?.marks ?? null}>
        {heat && hasTime && <SpanBar range={range} />}
      </Scrub>
      <div className="dock-transport" data-testid="dock-transport">
        {!rounds && !whole && (
          <button type="button" className="ghost icon-btn" disabled={!hasTime} aria-label={t('heat.timeline.toStart')} title={`${t('heat.timeline.toStart')} (${keyText('toStart')})`} data-usage="cmd:toStart" onClick={() => seek(range[0])}>
            <Icon name="toStart" />
          </button>
        )}
        <button type="button" className="dock-play" disabled={!hasTime} aria-label={t(playing ? 'docks.time.pause' : 'heat.timeline.play')} title={`${t(playing ? 'docks.time.pause' : 'heat.timeline.play')} (${keyText('play')}, ${t('docks.time.space')})`} data-usage="cmd:play" data-testid="dock-play" onClick={play}>
          <Icon name={playing ? 'pause' : 'play'} size={18} />
        </button>
        {rounds && (
          <div className="dock-rounds" role="group" aria-label={t('match.rounds.strip')}>
            <RoundButton what="prev" />
            <span className="dock-round-now">{round ? t('docks.time.round', { round: int(round.number), count: int(rounds.match.rounds.length) }) : t('match.rounds.none')}</span>
            <RoundButton what="next" />
          </div>
        )}
        <RoundButton what="again" />
        {!whole && (
          <button type="button" className={`ghost icon-btn${back ? ' on' : ''}`} disabled={!hasTime} aria-pressed={back} aria-label={t('docks.time.back')} title={`${t('docks.time.back')} (${keyText('playBack')})`} data-usage="cmd:playBack" data-testid="dock-back" onClick={() => runShortcut('playBack')}>
            <Icon name="playBack" />
          </button>
        )}
        {!whole && <Clock {...at} />}
        {jump && jump.there.length > 0 && <EventJump jump={jump} mode={mode} />}
        {!whole && dataset && hasTime && <BookmarkButton engine={engine} dataset={dataset} span={at.span} keys={mode === 'team'} />}
        {!whole && <SpeedStepper speed={tl.speed} />}
        {heat && (
          <div className={`dock-showing${whole ? '' : ' full'}`} role="group" aria-label={t('docks.time.showing')}>
            <span className="dock-label">{t('docks.time.showing')}</span>
            {!whole && <ShowingPicker now={now} word={word} onPick={show} />}
            <div className="seg">
              {SHOWING.map((s) => (
                <button
                  key={s}
                  type="button"
                  className={now === s ? 'on' : ''}
                  aria-pressed={now === s}
                  disabled={!hasTime && s !== 'whole'}
                  title={t(`docks.time.${s}Title`)}
                  data-usage={`show:${s}`}
                  data-testid={`show-${s}`}
                  // The span again: how long it is.
                  onClick={() => (now === s && s === 'last' ? setMore(true) : show(s))}
                >
                  {word(s)}
                </button>
              ))}
            </div>
          </div>
        )}
        {whole && hasTime && <span className="dock-label dock-calm">{t('docks.time.calm')}</span>}
        <span className="dock-space" />
        {dataset && <ChartsButton />}
        {!whole && <TimeMore open={more} onOpen={setMore} lines={mode === 'heat-lines'} round={!!round} />}
      </div>
    </>
  );
}

/** Where the bar has no room for the choices side by side: the one in force, and the list of them over it, each with what it does. */
function ShowingPicker({ now, word, onPick }: { now: Showing; word: (s: Showing) => string; onPick: (s: Showing) => void }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const box = usePopover('showing', open, close);
  return (
    <div className="dock-show-pick" ref={box}>
      <button type="button" aria-expanded={open} aria-haspopup="dialog" title={t('docks.time.showing')} data-usage="panel:showing" data-testid="show-pick" onClick={() => setOpen(!open)}>
        <span>{word(now)}</span> <Icon name="chevron" size={11} />
      </button>
      {open && (
        <div className="dock-pop" role="radiogroup" aria-label={t('docks.time.showing')}>
          {SHOWING.map((s) => (
            <button key={s} type="button" role="radio" aria-checked={now === s} className={now === s ? 'on' : ''} data-usage={`show:${s}`} data-testid={`pick-${s}`} onClick={() => (onPick(s), close())}>
              <b>{word(s)}</b>
              <small>{t(`docks.time.${s}Title`)}</small>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Now and then: a speed of one's own, the tail and its length, looping; in a card over the bar. */
function TimeMore({ open, onOpen, lines, round }: { open: boolean; onOpen: (v: boolean) => void; lines: boolean; round: boolean }) {
  const close = useCallback(() => onOpen(false), [onOpen]);
  const box = usePopover(null, open, close);
  const speed = useStore((s) => s.timeline.speed);
  return (
    <div className="dock-time-more" ref={box}>
      <button type="button" className={`ghost icon-btn${open ? ' on' : ''}`} aria-expanded={open} aria-label={t('docks.time.more')} title={t('docks.time.more')} data-usage="panel:timeMore" data-testid="time-more" onClick={() => onOpen(!open)}>
        <Icon name="more" />
      </button>
      {open && (
        <div className="dock-pop" role="dialog" aria-label={t('docks.time.more')}>
          <div className="dock-pop-head">
            {t('docks.time.more')}
            <CloseX way="time-more" onClose={close} />
          </div>
          <label>
            {t('heat.timeline.speed')}
            <SpeedControl speed={speed} onSpeed={setSpeed} />
          </label>
          <TimeSettings lines={lines} round={round} />
        </div>
      )}
    </div>
  );
}
