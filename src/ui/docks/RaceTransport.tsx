/** The race's bar in the docks: play and the lap clock, the jump to the corners, the mistakes or the bookmarks, the speed, and how the cars are lined up. */

import { memo, useCallback, useMemo, useState } from 'react';
import { formatLapTime } from '../../race/lap';
import type { ReplayMode } from '../../race/replay';
import { raceClock, useRaceStore } from '../../state/raceStore';
import { t } from '../../i18n';
import { lengthArg } from '../../state/unitsStore';
import { lineUpAt } from '../race/actions';
import { CloseX } from '../shell/wayBack';
import { Icon } from '../shell/Icon';
import { keyText } from '../shell/shortcuts';
import { RACE_JUMPS, useJump } from './jump';
import { raceMarks, useRaceMarks } from '../../race/marks';
import { raceStops, toggleRaceMark } from './lapStep';
import { Jump, SpeedStepper, usePopover } from './TimeParts';

interface Props {
  clock: number;
  end: number;
  /** Where the reference is now, metres. */
  distance: number;
  modes: Array<{ value: ReplayMode; label: string; title: string }>;
  speeds: readonly number[];
}

export function RaceTransport({ clock, end, distance, modes, speeds }: Props) {
  const replay = useRaceStore((s) => s.replay);
  const ready = useRaceStore((s) => !!s.analysis);
  const patch = useRaceStore((s) => s.patchReplay);
  const charts = useRaceStore((s) => s.view.charts);
  const patchView = useRaceStore((s) => s.patchView);
  const play = t(replay.playing ? 'docks.time.pause' : 'heat.timeline.play');
  return (
    <div className="race-transport dock-race-transport">
      <button type="button" className="dock-play" disabled={!ready} aria-label={play} title={`${play} (${keyText('racePlay')})`} data-usage="cmd:racePlay" data-testid="race-play" onClick={() => patch({ playing: !replay.playing })}>
        <Icon name={replay.playing ? 'pause' : 'play'} />
      </button>
      <span className="mono clock" title={t('race.ui.transport.clock', { time: formatLapTime(clock), end: formatLapTime(end), m: lengthArg(distance) })}>
        {formatLapTime(clock)} / {formatLapTime(end)}
      </span>
      <RaceJumps />
      <button type="button" className="ghost icon-btn" disabled={!ready} aria-label={t('docks.time.bookmark')} title={t('docks.laps.bookmarkTitle')} data-usage="race:bookmark" data-testid="race-bookmark" onClick={() => toggleRaceMark(distance)}>
        <Icon name="flag" size={15} />
      </button>
      <SpeedStepper speed={replay.speed} steps={speeds} keys={false} onSpeed={(speed) => patch({ speed })} />
      <input className="scrub" type="range" min={0} max={Math.max(0.001, end)} step={0.01} value={Math.min(clock, end)} disabled={!ready} aria-label={t('docks.laps.position')} onChange={(e) => raceClock.set(Number(e.target.value))} />
      <div className="seg" role="group">
        {modes.map((m) => (
          <button key={m.value} type="button" className={m.value === replay.mode ? 'on' : ''} aria-pressed={m.value === replay.mode} title={m.title} data-usage={`race:mode-${m.value}`} onClick={() => patch({ mode: m.value, anchorS: m.value === 'anchor' ? distance : replay.anchorS })}>
            {m.label}
          </button>
        ))}
      </div>
      <button type="button" className={`ghost dock-charts${charts ? ' on' : ''}`} aria-pressed={charts} aria-label={t(charts ? 'race.ui.transport.hideCharts' : 'race.ui.transport.showCharts')} title={t(charts ? 'race.ui.transport.hideCharts' : 'race.ui.transport.showCharts')} data-usage="race:charts" data-testid="charts-button" onClick={() => patchView({ charts: !charts })}>
        <Icon name="analyse" /> <span>{t('chartsBar.title')}</span>
      </button>
      <More distance={distance} />
    </div>
  );
}

/** Apart from the clock, which moves it every frame. */
const RaceJumps = memo(function RaceJumps() {
  const analysis = useRaceStore((s) => s.analysis);
  const focusId = useRaceStore((s) => s.focusId);
  const following = useRaceStore((s) => s.follow !== null);
  const choice = useJump((s) => s.race);
  const laps = useRaceStore((s) => s.laps);
  const marks = useRaceMarks((s) => raceMarks(laps, s));
  const there = useMemo(() => {
    if (!analysis) return [];
    const stops = raceStops(analysis, focusId, marks);
    return RACE_JUMPS.map((kind) => ({ kind, count: stops[kind].length })).filter((x) => x.count);
  }, [analysis, focusId, marks]);
  if (!there.length) return null;
  const kind = there.some((x) => x.kind === choice.kind) ? choice.kind : there[0].kind;
  return <Jump kind={kind} choice={choice} there={there} following={following} patch={(p) => useJump.getState().patch('race', p)} />;
});

function More({ distance }: { distance: number }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const box = usePopover(null, open, close);
  const loop = useRaceStore((s) => s.replay.loop);
  const ready = useRaceStore((s) => !!s.analysis);
  const patch = useRaceStore((s) => s.patchReplay);
  return (
    <div className="dock-time-more" ref={box}>
      <button type="button" className={`ghost icon-btn${open ? ' on' : ''}`} aria-expanded={open} aria-label={t('docks.time.more')} title={t('docks.time.more')} data-usage="panel:raceMore" data-testid="race-more" onClick={() => setOpen(!open)}>
        <Icon name="more" />
      </button>
      {open && (
        <div className="dock-pop" role="dialog" aria-label={t('docks.time.more')}>
          <div className="dock-pop-head">
            {t('docks.time.more')}
            <CloseX way="race-more" onClose={close} />
          </div>
          <label className="dock-check">
            <input type="checkbox" checked={loop} onChange={(e) => patch({ loop: e.target.checked })} />
            {t('race.ui.transport.loop')}
          </label>
          <button type="button" disabled={!ready} title={t('race.ui.transport.lineUpTitle')} onClick={() => (lineUpAt(distance, 0), close())}>
            {t('race.ui.transport.lineUp')}
          </button>
          <button type="button" disabled={!ready} title={t('race.ui.transport.start')} onClick={() => (raceClock.set(0), close())}>
            {t('radial.item.toStart')}
          </button>
        </div>
      )}
    </div>
  );
}
