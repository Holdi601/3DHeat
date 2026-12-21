/**
 * The bottom bar of the docks on Heatmap and Match: play beside the round and
 * its arrows, the time, the next event, the speed, and how much of the time
 * played is on the picture ("Showing"). What is needed now and then (playing
 * backwards, the tail's length, looping) is behind one button. The scrubber,
 * the clock and the strip of rounds are the classic time bar's own
 * (ui/Timeline.tsx, ui/match/Rounds.tsx); the time is written by the frame,
 * nothing here draws again while it runs.
 */

import { useEffect, useRef, useState } from 'react';
import { int, num, t, useLang } from '../../i18n';
import { PLAYBACK_SPEEDS, saveSpeed } from '../../state/playbackSpeed';
import { useStore, type TimelineSettings } from '../../state/store';
import { RoundBar, RoundButton } from '../match/Rounds';
import { hasEvents } from '../replay/eventStep';
import { Icon } from '../shell/Icon';
import { keyText, runShortcut } from '../shell/shortcuts';
import { Clock, Scrub, SpeedControl, TimeSettings, usePlaySpan } from '../Timeline';

/** What of the time is on the picture. */
export type Showing = 'whole' | 'upToNow' | 'last' | 'instant';
export const SHOWING: Showing[] = ['whole', 'upToNow', 'last', 'instant'];

/** "Showing" is the time bar's mode and its history in one. */
export function showingOf(tl: Pick<TimelineSettings, 'mode' | 'window'>): Showing {
  if (tl.mode === 'all') return 'whole';
  return tl.window === 'cumulative' ? 'upToNow' : tl.window === 'fixed' ? 'last' : 'instant';
}

export function patchFor(s: Showing): Partial<Pick<TimelineSettings, 'mode' | 'window'>> {
  if (s === 'whole') return { mode: 'all' };
  return { mode: 'play', window: s === 'upToNow' ? 'cumulative' : s === 'last' ? 'fixed' : 'lifetime' };
}

/** The next speed of the list up or down from the one now, which may be one of its own. */
export function speedStep(now: number, up: boolean): number {
  const next = up ? PLAYBACK_SPEEDS.find((x) => x > now * 1.0001) : [...PLAYBACK_SPEEDS].reverse().find((x) => x < now * 0.9999);
  return next ?? now;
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

  const play = () => {
    if (playing) return setPlaying(false);
    // From the whole at once the picture is built up along the match, from its start.
    if (at.isAll) {
      patchTimeline({ mode: 'play', window: 'cumulative', reverse: false });
      if (heat) seek(range[0]);
    } else patchTimeline({ reverse: false });
    setPlaying(true);
  };
  const show = (s: Showing) => {
    patchTimeline(patchFor(s));
    if (s === 'whole') setPlaying(false);
  };
  const speed = (v: number) => {
    patchTimeline({ speed: v });
    saveSpeed(v);
  };
  const now = showingOf(tl);

  return (
    <>
      <RoundBar />
      <Scrub {...at} />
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
        {!whole && <Clock {...at} />}
        {!whole && hasEvents(dataset) && (
          <div className="dock-step" role="group" aria-label={t('docks.time.event')}>
            <button type="button" className="ghost icon-btn" aria-label={t('docks.time.prevEvent')} title={`${t('docks.time.prevEvent')} (${keyText('prevEvent')})`} data-usage="cmd:prevEvent" onClick={() => runShortcut('prevEvent')}>
              <Icon name="left" size={14} />
            </button>
            <span>{t('docks.time.event')}</span>
            <button type="button" className="ghost icon-btn" aria-label={t('docks.time.nextEvent')} title={`${t('docks.time.nextEvent')} (${keyText('nextEvent')})`} data-usage="cmd:nextEvent" onClick={() => runShortcut('nextEvent')}>
              <Icon name="right" size={14} />
            </button>
          </div>
        )}
        {!whole && (
          <div className="dock-step" role="group" aria-label={t('heat.timeline.speed')}>
            <button type="button" className="ghost icon-btn" aria-label={t('docks.time.slower')} title={`${t('docks.time.slower')} (${keyText('slower')})`} data-usage="cmd:slower" onClick={() => speed(speedStep(tl.speed, false))}>
              <span aria-hidden="true">−</span>
            </button>
            <SpeedControl speed={tl.speed} onSpeed={speed} />
            <button type="button" className="ghost icon-btn" aria-label={t('docks.time.faster')} title={`${t('docks.time.faster')} (${keyText('faster')})`} data-usage="cmd:faster" onClick={() => speed(speedStep(tl.speed, true))}>
              <span aria-hidden="true">+</span>
            </button>
          </div>
        )}
        {heat && (
          <div className="dock-showing" role="group" aria-label={t('docks.time.showing')}>
            <span className="dock-label">{t('docks.time.showing')}</span>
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
                  {s === 'last' ? t('docks.time.last', { s: num(tl.windowSeconds, tl.windowSeconds < 10 ? 1 : 0) }) : t(`docks.time.${s}`)}
                </button>
              ))}
            </div>
          </div>
        )}
        {whole && hasTime && <span className="dock-label dock-calm">{t('docks.time.calm')}</span>}
        <span className="dock-space" />
        {!whole && <TimeMore open={more} onOpen={setMore} lines={mode === 'heat-lines'} round={!!round} />}
      </div>
    </>
  );
}

/** Now and then: backwards, the tail and its length, looping; in a card over the bar. */
function TimeMore({ open, onOpen, lines, round }: { open: boolean; onOpen: (v: boolean) => void; lines: boolean; round: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const back = useStore((s) => s.timeline.playing && s.timeline.reverse);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !box.current?.contains(e.target as Node) && onOpen(false);
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      onOpen(false);
      e.stopPropagation();
    };
    window.addEventListener('pointerdown', away);
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('pointerdown', away);
      window.removeEventListener('keydown', key, true);
    };
  }, [open, onOpen]);
  return (
    <div className="dock-time-more" ref={box}>
      <button type="button" className={`ghost icon-btn${open ? ' on' : ''}`} aria-expanded={open} aria-label={t('docks.time.more')} title={t('docks.time.more')} data-usage="panel:timeMore" data-testid="time-more" onClick={() => onOpen(!open)}>
        <Icon name="more" />
      </button>
      {open && (
        <div className="dock-pop" role="dialog" aria-label={t('docks.time.more')}>
          <button type="button" className={back ? 'on' : ''} aria-pressed={back} data-usage="cmd:playBack" onClick={() => runShortcut('playBack')}>
            <Icon name="playBack" size={14} /> {t('docks.time.back')} <kbd>{keyText('playBack')}</kbd>
          </button>
          <TimeSettings lines={lines} round={round} />
        </div>
      )}
    </div>
  );
}
