import { useEffect, useState } from 'react';
import { formatLapTime } from '../../race/lap';
import { cancelLapTool, fromLaps, lookForLapTools, runLapTool, toolFor, useLapTools, type LapToolJob } from '../../race/lapTool';
import { useRaceStore } from '../../state/raceStore';
import { num, t } from '../../i18n';
import { loadLapFiles } from './actions';

function stepText(step: string): string {
  switch (step) {
    case 'reading':
      return t('race.ui.coach.find.step.reading');
    case 'track':
      return t('race.ui.coach.find.step.track');
    case 'lines':
      return t('race.ui.coach.find.step.lines');
    case 'setups':
      return t('race.ui.coach.find.step.setups');
    default:
      return t('race.ui.coach.find.step.other');
  }
}

export function whyNot(e: LapToolJob['error']): string {
  switch (e?.code) {
    case 'noGame':
      return t('race.ui.coach.find.error.noGame');
    case 'noCar':
      return t('race.ui.coach.find.error.noCar');
    case 'noTrack':
      return t('race.ui.coach.find.error.noTrack');
    case 'noLap':
      return t('race.ui.coach.find.error.noLap');
    case 'holes':
      return t('race.ui.coach.find.error.holes');
    default:
      return e?.text ? t('race.ui.coach.find.error.said', { text: e.text }) : t('race.ui.coach.find.error.other');
  }
}

/** Whether this computer can work out a best lap for one of the loaded laps. */
export function useCanFind(): boolean {
  const laps = useRaceStore((s) => s.laps);
  const tools = useLapTools((s) => s.tools);
  useEffect(() => void lookForLapTools(), []);
  return laps.some((l) => toolFor(l, tools));
}

/** Starts the lap tool of this computer on a recorded lap, shows how far it is, and loads what it finds. */
export function FindBestLap() {
  const laps = useRaceStore((s) => s.laps);
  const focusId = useRaceStore((s) => s.focusId);
  const { tools, job } = useLapTools();
  const [picked, setPicked] = useState<string | null>(null);
  const can = laps.filter((l) => toolFor(l, tools)).sort((a, b) => a.seconds - b.seconds);
  // The one the user picked, else the one looked at where they chose it, else the quickest.
  const lap = can.find((l) => l.id === picked) ?? can.find((l) => l.id === focusId && l.seconds < 1.07 * can[0].seconds) ?? can[0];
  if (!lap) return null;
  const run = async () => {
    const text = await runLapTool(toolFor(lap, tools)!, lap, laps);
    if (!text) return;
    // A newer answer takes the place of an older one.
    const store = useRaceStore.getState();
    for (const l of store.laps.filter((x) => x.coach)) store.removeLap(l.id);
    await loadLapFiles([new File([text], 'best-lap.json', { type: 'application/json' })]);
  };
  if (job?.state === 'running')
    return (
      <div className="find-lap">
        <div className="row">
          <progress max={1} value={job.progress} aria-label={t('race.ui.coach.find.button')} style={{ flex: 1 }} />
          <span className="mono">{num(100 * job.progress, 0)} %</span>
          <button onClick={() => void cancelLapTool()}>{t('race.ui.coach.find.cancel')}</button>
        </div>
        <div className="hint">{stepText(job.step)} {t('race.ui.coach.find.wait')}</div>
      </div>
    );
  return (
    <div className="find-lap">
      <div className="hint">
        {t('race.ui.coach.find.intro')}
        {fromLaps(toolFor(lap, tools)!, lap) && <> {t('race.ui.coach.find.fromLaps')}</>}
      </div>
      <div className="row">
        <select value={lap.id} aria-label={t('race.ui.coach.find.lap')} onChange={(e) => setPicked(e.target.value)}>
          {can.map((l) => (
            <option key={l.id} value={l.id}>
              {l.place === undefined ? '' : `#${l.place} · `}
              {formatLapTime(l.seconds)}
            </option>
          ))}
        </select>
        <button className="primary" onClick={() => void run()}>
          {t('race.ui.coach.find.button')}
        </button>
      </div>
      {job?.state === 'failed' && <div className="hint" role="alert">{whyNot(job.error)}</div>}
    </div>
  );
}
