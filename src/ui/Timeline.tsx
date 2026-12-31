import { useEffect, useRef, useState, type ReactNode } from 'react';
import { playbackRange } from '../data/sessions';
import { useStore } from '../state/store';
import type { TimelineMode, WindowMode } from '../state/store';
import { useAnimationFrame, useEngine } from './EngineContext';
import { num, t } from '../i18n';
import { ReplayMarks, type MarkStops } from './replay/ReplayMarks';
import { NoteMarks } from './notes/NoteMarks';
import { MAX_SPEED, MIN_SPEED, parseSpeed, saveSpeed, speedDigits, speedOptions } from '../state/playbackSpeed';
import { NumberBox } from './NumberBox';
import { realDate, seriesAt } from '../data/series';
import type { Dataset } from '../state/types';
import { setTileTimeWindow, useTileHeat } from '../render/heatTiles/tileHeat';
import { RoundBar, RoundButton, useRounds, wholeMatch } from './match/Rounds';
import { useRoundStore } from '../state/roundStore';

export const windowModes = (): Array<{ value: WindowMode; label: string; title: string }> => [
  {
    value: 'cumulative',
    label: t('heat.timeline.window.cumulative'),
    title: t('heat.timeline.window.cumulativeTitle'),
  },
  {
    value: 'fixed',
    label: t('heat.timeline.window.fixed'),
    title: t('heat.timeline.window.fixedTitle'),
  },
  {
    value: 'lifetime',
    label: t('heat.timeline.window.lifetime'),
    title: t('heat.timeline.window.lifetimeTitle'),
  },
];

/** A playback speed as the menu shows it: with as many decimals as it has. */
function speedLabel(s: number): string {
  return t('heat.timeline.speedOption', { speed: num(s, speedDigits(s)) });
}

/**
 * The speed menu, and in its place a box for any speed when "Custom" is picked:
 * Enter or leaving the box takes it, Escape or a speed that is not one keeps the old.
 */
export function SpeedControl({ speed, onSpeed }: { speed: number; onSpeed: (v: number) => void }) {
  const [typing, setTyping] = useState<string | null>(null);
  if (typing !== null) {
    const bad = parseSpeed(typing) === null;
    const done = (take: boolean) => {
      const v = parseSpeed(typing);
      if (take && v !== null) onSpeed(v);
      setTyping(null);
    };
    return (
      <input
        className="narrow"
        autoFocus
        value={typing}
        aria-invalid={bad}
        style={bad ? { outline: '1px solid var(--bad)' } : undefined}
        title={t('heat.timeline.speedCustomTitle', { min: num(MIN_SPEED, 3), max: num(MAX_SPEED, 0) })}
        onChange={(e) => setTyping(e.target.value)}
        onFocus={(e) => e.target.select()}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !bad) done(true);
          else if (e.key === 'Escape') done(false);
        }}
        onBlur={() => done(true)}
      />
    );
  }
  return (
    <select
      value={speed}
      onChange={(e) => (e.target.value === 'custom' ? setTyping(String(speed)) : onSpeed(Number(e.target.value)))}
    >
      {speedOptions(speed).map((s) => (
        <option key={s} value={s}>
          {speedLabel(s)}
        </option>
      ))}
      <option value="custom">{t('heat.timeline.speedCustom')}</option>
    </select>
  );
}

/**
 * Timeline controls: a stretch of time for heat from tiles of a pick with a time
 * column (`TileTimeline`), else the rows' playback: `rows`, or the classic bar (`RowTimeline`).
 */
export function Timeline({ rows }: { rows?: ReactNode }) {
  const tileTime = useTileHeat((s) => (s.on && s.from === 'files' ? s.timeRange : null));
  return tileTime ? <TileTimeline range={tileTime} /> : (rows ?? <RowTimeline />);
}

/**
 * Heat from tiles over a stretch of time: `All` every row, `Window` only the rows
 * whose time lies in the span ending where the slider is. No playback: each new
 * stretch is counted again (its first picture at once from the time buckets).
 */
function TileTimeline({ range }: { range: readonly [number, number] }) {
  const win = useTileHeat((s) => s.timeWindow);
  const pending = useTileHeat((s) => s.timePending);
  const [lo, hi] = range;
  const span = Math.max(1e-6, hi - lo);
  const [length, setLength] = useState(() => (win ? win[1] - win[0] : span / 10));
  const end = win ? win[1] : hi;
  const show = (e: number, len = length) => {
    const to = Math.min(hi, Math.max(lo, e));
    setTileTimeWindow([Math.max(lo, to - len), to]);
  };
  return (
    <>
      <div className="scrub">
        <input
          type="range"
          min={lo}
          max={hi}
          step={span / 20000}
          value={end}
          disabled={!win}
          title={t('heat.timeline.tilesWindowTitle')}
          onChange={(e) => show(Number(e.target.value))}
        />
      </div>
      <div className="tl-controls">
        <div className="seg" style={{ flex: '0 0 auto' }}>
          <button className={!win ? 'on' : ''} title={t('heat.timeline.allTitle')} onClick={() => setTileTimeWindow(null)}>
            {t('heat.timeline.all')}
          </button>
          <button className={win ? 'on' : ''} title={t('heat.timeline.tilesWindowTitle')} onClick={() => !win && show(lo + Math.min(length, span))}>
            {t('heat.timeline.window.fixed')}
          </button>
        </div>
        <span className="clock">
          {win
            ? t('heat.timeline.tilesClock', { from: formatClock(win[0] - lo), to: formatClock(win[1] - lo), span: formatClock(span) })
            : t('heat.timeline.allClock', { span: formatClock(span) })}
        </span>
        {win && (
          <label title={t('heat.timeline.spanTitle')}>
            {t('heat.timeline.span')}
            <NumberBox
              className="narrow"
              min={span / 10000}
              step={1}
              digits={3}
              value={length}
              onChange={(v) => {
                const len = Math.min(span, Math.max(span / 10000, v));
                setLength(len);
                show(end, len);
              }}
            />
            {t('heat.timeline.seconds')}
          </label>
        )}
        <span className="spacer" />
        <span className="progress-note">{t(pending ? 'heat.timeline.tilesCounting' : win ? 'heat.timeline.tilesWindow' : 'heat.timeline.tilesAll')}</span>
      </div>
    </>
  );
}

/** What the time bar stands for: the round on, the match watched, or the whole of the data. */
export function usePlaySpan() {
  const dataset = useStore((s) => s.dataset);
  const mode = useStore((s) => s.mode);
  const session = useStore((s) => s.team.session);
  // The selected session's span in team mode, so the scrubber covers the match
  // being watched rather than the whole file. See `playbackRange`.
  // Data with rounds: the round on, or the whole match it is in (match/Rounds.tsx).
  const rounds = useRounds();
  const whole = useRoundStore((s) => s.whole);
  const isAll = useStore((s) => s.timeline.mode === 'all');
  const round = rounds?.round ?? null;
  const range = rounds && round ? (whole ? wholeMatch(rounds) : [round.start, round.end]) : dataset ? playbackRange(dataset, mode, session) : [0, 1];
  return { dataset, mode, rounds, round, range, span: Math.max(1e-6, range[1] - range[0]), hasTime: !!dataset?.time, isAll };
}

type PlaySpan = ReturnType<typeof usePlaySpan>;

/** The scrubber with the marks of events, notes and marks on it. */
export function Scrub({ dataset, range, span, hasTime, isAll, stops, children }: PlaySpan & { stops?: MarkStops | null; children?: ReactNode }) {
  const engine = useEngine();
  const seek = useStore((s) => s.seek);
  const slider = useRef<HTMLInputElement>(null);
  const dragging = useRef(false);

  // Release the drag from the window, not the input. A pointer released outside
  // the slider never fires the element's own pointerup, which would leave the
  // scrubber stuck detached from playback for the rest of the session.
  useEffect(() => releaseAnywhere(dragging), []);

  // Mirror the engine's playhead into the scrubber without React state, so
  // playback stays smooth no matter what the panels are doing.
  useAnimationFrame(() => {
    if (engine && slider.current && !dragging.current) slider.current.value = String(engine.live.playhead);
  }, !!engine && !!dataset);

  return (
    <div className="scrub">
      <input
        // Remount on dataset change so the uncontrolled value picks up the
        // new range instead of keeping the old dataset's position.
        key={dataset?.id ?? 'none'}
        ref={slider}
        type="range"
        min={range[0]}
        max={range[1]}
        step={span / 20000}
        defaultValue={range[0]}
        disabled={!hasTime || isAll}
        onPointerDown={() => {
          dragging.current = true;
        }}
        onChange={(e) => seek(Number(e.target.value))}
      />
      <ReplayMarks range={range} stops={stops} />
      <NoteMarks range={range} />
      {children}
    </div>
  );
}

/** The time shown, written by the frame as the scrubber is. */
export function Clock({ dataset, range, span, isAll }: PlaySpan) {
  const engine = useEngine();
  const clock = useRef<HTMLSpanElement>(null);
  useAnimationFrame(() => {
    if (!engine || !dataset || !clock.current) return;
    const head = engine.live.playhead;
    const fine = useStore.getState().timeline.speed < TENTHS_BELOW;
    const txt = isAll
      ? t('heat.timeline.allClock', { span: formatClock(span) })
      : dataset.timeLabel
        ? `${formatClock(head + (dataset.timeOrigin ?? 0), fine)} / ${formatClock(range[1] + (dataset.timeOrigin ?? 0))} ${dataset.timeLabel}${seriesClock(dataset, head)}`
        : `${formatClock(head - range[0], fine)} / ${formatClock(span)}${
          dataset.epochMs
            ? `   ${new Date(dataset.epochMs + head * 1000).toISOString().slice(11, 19)}Z`
            : ''
        }${seriesClock(dataset, head)}`;
    if (clock.current.textContent !== txt) clock.current.textContent = txt;
  }, !!engine && !!dataset);
  return (
    <span className="clock" ref={clock}>
      —
    </span>
  );
}

/**
 * Timeline controls.
 *
 * The mode toggle is the important part: `All` ignores the playhead completely,
 * which answers "where does this happen" over the whole dataset, while `Play`
 * answers "when". They are different questions, so scrubbing to the end is not a
 * substitute for the first.
 */
function RowTimeline() {
  const at = usePlaySpan();
  const { dataset, mode, round, range, hasTime, isAll } = at;
  const tileHeat = useTileHeat((s) => s.on);
  const timeline = useStore((s) => s.timeline);
  const seek = useStore((s) => s.seek);
  const setPlaying = useStore((s) => s.setPlaying);
  const patchTimeline = useStore((s) => s.patchTimeline);
  const lines = mode === 'heat-lines';

  const setMode = (mode: TimelineMode) => {
    patchTimeline({ mode });
    if (mode === 'all') setPlaying(false);
  };

  return (
    <>
      <RoundBar />
      <Scrub {...at} />
      <div className="tl-controls">
        <div className="seg" style={{ flex: '0 0 auto' }}>
          <button
            className={isAll ? 'on' : ''}
            title={t('heat.timeline.allTitle')}
            onClick={() => setMode('all')}
          >
            {t('heat.timeline.all')}
          </button>
          <button
            className={!isAll ? 'on' : ''}
            disabled={!hasTime}
            title={t('heat.timeline.playTitle')}
            onClick={() => setMode('play')}
          >
            {t('heat.timeline.play')}
          </button>
        </div>

        {!isAll && (
          <>
            {mode === 'team' && (
              <button
                className={timeline.reverse ? 'play on' : 'play'}
                disabled={!hasTime}
                title={t(timeline.playing && timeline.reverse ? 'heat.timeline.pauseKey' : 'heat.timeline.reverseKey', { key: 'J' })}
                onClick={() => {
                  if (timeline.playing && timeline.reverse) setPlaying(false);
                  else {
                    patchTimeline({ reverse: true });
                    setPlaying(true);
                  }
                }}
              >
                {timeline.playing && timeline.reverse ? '❚❚' : '◀'}
              </button>
            )}
            <RoundButton what="prev" />
            <button
              className="play"
              disabled={!hasTime}
              title={t(timeline.playing && !timeline.reverse ? 'heat.timeline.pauseKey' : 'heat.timeline.playKey', { key: 'K' })}
              onClick={() => {
                if (timeline.playing && !timeline.reverse) setPlaying(false);
                else {
                  patchTimeline({ reverse: false });
                  setPlaying(true);
                }
              }}
            >
              {timeline.playing && !timeline.reverse ? '❚❚' : '▶'}
            </button>
            <RoundButton what="next" />
            <RoundButton what="again" />
            {!round && (
              <button disabled={!hasTime} title={t('heat.timeline.toStart')} onClick={() => seek(range[0])}>
                ⏮
              </button>
            )}
          </>
        )}

        <Clock {...at} />

        {!isAll && (
          <>
            <label>
              {t('heat.timeline.speed')}
              <SpeedControl
                speed={timeline.speed}
                onSpeed={(speed) => {
                  patchTimeline({ speed });
                  saveSpeed(speed);
                }}
              />
            </label>

            <TimeSettings lines={lines} round={!!round} />
          </>
        )}

        <span className="spacer" />
        <span className="progress-note">
          {dataset
            ? dataset.name
            : tileHeat
              ? t('heat.timeline.tiles')
              : t('heat.timeline.empty')}
        </span>
      </div>
    </>
  );
}

/** Which of the time played stays on the picture, how long, and what the end does. */
export function TimeSettings({ lines, round }: { lines: boolean; round: boolean }) {
  const timeline = useStore((s) => s.timeline);
  const patchTimeline = useStore((s) => s.patchTimeline);
  return (
    <>
      <label title={t('heat.timeline.historyTitle')}>
        {t('heat.timeline.history')}
        <select
          value={timeline.window}
          onChange={(e) => patchTimeline({ window: e.target.value as WindowMode })}
        >
          {windowModes().map((w) => (
            <option key={w.value} value={w.value} title={w.title}>
              {w.label}
            </option>
          ))}
        </select>
      </label>

      {/*
        Line heat draws each route's tail over the span in either history
        but the cumulative one - it has no per-row lifetime - so the span
        is shown in both there, and the lifetime's own controls are not.
      */}
      {(timeline.window === 'fixed' || (lines && timeline.window === 'lifetime')) && (
        <label title={t('heat.timeline.spanTitle')}>
          {t('heat.timeline.span')}
          <NumberBox
            className="narrow"
            min={0.01}
            step={1}
            digits={3}
            value={timeline.windowSeconds}
            onChange={(v) => patchTimeline({ windowSeconds: v })}
          />
          {t('heat.timeline.seconds')}
        </label>
      )}

      {timeline.window === 'lifetime' && !lines && (
        <>
          <label title={t('heat.timeline.fallbackLifeTitle')}>
            {t('heat.timeline.fallbackLife')}
            <input
              className="narrow"
              type="number"
              min={0}
              step={1}
              value={timeline.defaultLifetime}
              onChange={(e) =>
                patchTimeline({ defaultLifetime: Math.max(0, Number(e.target.value) || 0) })
              }
            />
            {t('heat.timeline.seconds')}
          </label>
          <label title={t('heat.timeline.fadeTitle')}>
            {t('heat.timeline.fade')}
            <NumberBox
              className="narrow"
              min={0}
              max={1}
              step={0.05}
              digits={2}
              value={timeline.fadeOut}
              onChange={(v) => patchTimeline({ fadeOut: v })}
            />
          </label>
        </>
      )}

      {/* A round's end has its own choice, in the bar of rounds. */}
      {!round && (
        <label>
          <input
            type="checkbox"
            checked={timeline.loop}
            onChange={(e) => patchTimeline({ loop: e.target.checked })}
          />
          {t('heat.timeline.loop')}
        </label>
      )}
    </>
  );
}

/** A campaign series' session and real date at the playhead (`Dataset.series`), '' for other data. */
function seriesClock(d: Dataset, head: number): string {
  const at = seriesAt(d, head);
  if (!at) return '';
  return `   ${
    at.inBreak
      ? t('heat.timeline.seriesBreak', { date: realDate(at.real) })
      : t('heat.timeline.seriesSession', { n: at.index + 1, of: at.of, date: realDate(at.real) })
  }`;
}

/** Slower than this, the time is gone through frame by frame: then the clock shows tenths (DESIGN.md RA-21). */
export const TENTHS_BELOW = 0.3;

/** "00:30", or "00:30.4" with `tenths` (the language's decimal mark); hours when there are any. */
export function formatClock(seconds: number, tenths = false): string {
  const s = Math.max(0, seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (v: number) => String(Math.floor(v)).padStart(2, '0');
  if (h > 0) return `${h}:${pad(m)}:${pad(sec)}`;
  return tenths ? `${pad(m)}:${num(Math.floor(sec * 10) / 10, 1).padStart(4, '0')}` : `${pad(m)}:${pad(sec)}`;
}

/** The slider's drag ends wherever the pointer is let go; outside the component, whose match it would keep. */
function releaseAnywhere(dragging: { current: boolean }): () => void {
  const release = () => {
    dragging.current = false;
  };
  window.addEventListener('pointerup', release);
  window.addEventListener('pointercancel', release);
  return () => {
    window.removeEventListener('pointerup', release);
    window.removeEventListener('pointercancel', release);
  };
}
