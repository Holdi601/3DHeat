/** What the race's track is coloured by: the first thing in the bar over the view, and its key as a small box in the view. */

import { t, useLang } from '../../i18n';
import { useRaceStore, type RaceMap } from '../../state/raceStore';
import { RaceMapKey } from '../race/RacePanel';

const BY: { map: RaceMap; id: string }[] = [
  { map: 'none', id: 'lap' },
  { map: 'where', id: 'time' },
  { map: 'mistakes', id: 'mistakes' },
  { map: 'why', id: 'cause' },
  { map: 'helps', id: 'helps' },
];

export function RaceColours() {
  const map = useRaceStore((s) => s.view.map);
  const laps = useRaceStore((s) => s.laps.length > 0);
  if (!laps) return null;
  return (
    <div className="race-colours" role="group" aria-label={t('docks.track.label')} data-testid="race-colours">
      <span className="dock-label">{t('docks.track.label')}</span>
      <div className="seg">
        {BY.map((b) => (
          <button key={b.id} type="button" className={map === b.map ? 'on' : ''} aria-pressed={map === b.map} title={t(`docks.track.${b.id}Title`)} data-usage={`track:${b.id}`} data-testid={`track-${b.id}`} onClick={() => useRaceStore.getState().patchView({ map: b.map })}>
            {t(`docks.track.${b.id}`)}
          </button>
        ))}
      </div>
    </div>
  );
}

/** The key of the colours, where a colour is not a lap's own. */
export function RaceKey() {
  useLang();
  const map = useRaceStore((s) => s.view.map);
  const ready = useRaceStore((s) => !!s.analysis);
  if (!ready || map === 'none') return null;
  return (
    <div className="race-key" data-testid="race-key">
      <RaceMapKey map={map} />
    </div>
  );
}
