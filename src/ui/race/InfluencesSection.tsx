import { int, list, num, t } from '../../i18n';
import { lapInfluences, lapState, notRecorded, type InfluenceId, type InfluenceTopic, type LapSpan, type LapState } from '../../race/influences';
import type { AlignedLap } from '../../race/align';
import type { LapTrace } from '../../race/lap';
import { useRaceStore } from '../../state/raceStore';
import { unitPrefs, useUnits } from '../../state/unitsStore';
import { formatIn } from '../../units/format';
import { withUnit } from '../../race/schema';
import { Section } from '../controls';
import { useEngine } from '../EngineContext';
import { showEvent } from './actions';
import { secs } from './RacePanel';

const spans = (): [InfluenceId, string][] => [
  ['standing-water', t('race.ui.influences.water')],
  ['wet-track', t('race.ui.influences.wet')],
  ['car-ahead', t('race.ui.influences.carAhead')],
  ['damage', t('race.ui.influences.damage')],
  ['drs', t('race.ui.influences.drs')],
  ['push-to-pass', t('race.ui.influences.pushToPass')],
  ['pit-limiter', t('race.ui.influences.pitLimiter')],
  ['abs', t('race.ui.control.rows.abs')],
  ['tc', t('race.ui.control.rows.tc')],
];

function topicName(topic: InfluenceTopic): string {
  switch (topic) {
    case 'abs':
      return t('race.ui.influences.names.abs');
    case 'tc':
      return t('race.ui.influences.names.tc');
    case 'standing-water':
      return t('race.ui.influences.names.water');
    case 'car-ahead':
      return t('race.ui.influences.names.carAhead');
    case 'fuel':
      return t('race.ui.influences.names.fuel');
    case 'tyre-temp':
      return t('race.ui.influences.names.tyreTemp');
    case 'tyre-pressure':
      return t('race.ui.influences.names.tyrePressure');
    case 'tyre-wear':
      return t('race.ui.influences.names.tyreWear');
    case 'damage':
      return t('race.ui.influences.names.damage');
    default:
      return '';
  }
}

/** One psi in Pa: lap channels hold psi. */
const PSI = 6894.757;
const both = ([front, rear]: [number, number], show: (v: number) => string) => (Number.isFinite(front) && Number.isFinite(rear) ? `${show(front)} / ${show(rear)}` : '');
const percent = (v: number) => withUnit(num(v * 100, 0), '%');

const states = (): [string, (s: LapState) => string][] => [
  [t('race.ui.influences.fuel'), (s) => (!Number.isFinite(s.fuel) ? '' : s.fuelShare ? percent(s.fuel) : withUnit(num(s.fuel, 1), 'l'))],
  [t('race.ui.influences.tyreTemp'), (s) => both(s.tyreTemp, (v) => formatIn('temperature', v, unitPrefs(), 0))],
  [t('race.ui.influences.tyrePressure'), (s) => both(s.tyrePressure, (v) => formatIn('pressure', v * PSI, unitPrefs(), 1))],
  [t('race.ui.influences.tyreWear'), (s) => both(s.tyreWear, percent)],
];

/** One lap's cell of a span row: how often, how long, and a way there. */
function SpanCell({ lap, id }: { lap: AlignedLap; id: InfluenceId }) {
  const engine = useEngine();
  const of = lapInfluences(lap).filter((s) => s.id === id);
  if (!of.length) return <td>—</td>;
  const long = (s: LapSpan) => (s.to ?? lap.channels.time[lap.last]) - s.from;
  const seconds = of.reduce((n, s) => n + long(s), 0);
  const longest = of.reduce((p, s) => (long(s) > long(p) ? s : p));
  return (
    <td>
      <button type="button" className="link" title={t('race.ui.influences.show')} onClick={() => showEvent({ from: longest.a, to: longest.b }, engine)}>
        {t('race.ui.control.cell', { count: int(of.length), time: secs(seconds, 1) })}
      </button>
    </td>
  );
}

export function InfluenceTable({ laps, name }: { laps: AlignedLap[]; name: (lap: LapTrace) => string }) {
  const there = laps.map((l) => new Set(lapInfluences(l).map((s) => s.id)));
  const state = laps.map((l) => lapState(l.lap));
  const rows = states().map(([label, show]) => ({ label, cells: state.map(show) })).filter((r) => r.cells.some(Boolean));
  const missing = notRecorded(laps.map((l) => l.lap));
  const found = spans().filter(([id]) => there.some((s) => s.has(id)));
  return (
    <>
      {found.length + rows.length > 0 && (
        <table className="corner-table mono control-table">
          <thead>
            <tr>
              <th />
              {laps.map((l) => (
                <th key={l.lap.id}>{name(l.lap)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {found.map(([id, label]) => (
              <tr key={id}>
                <td>{label}</td>
                {laps.map((l) => (
                  <SpanCell key={l.lap.id} lap={l} id={id} />
                ))}
              </tr>
            ))}
            {rows.map((r) => (
              <tr key={r.label}>
                <td>{r.label}</td>
                {r.cells.map((c, i) => (
                  <td key={laps[i].lap.id}>{c || '—'}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="hint">
        {t('race.ui.influences.hint')} {missing.length > 0 && t('race.ui.influences.notRecorded', { items: list(missing.map(topicName)) })}
      </div>
    </>
  );
}

/** What helped or hindered the focused lap and the one it is compared with. */
export function InfluencesSection() {
  useUnits();
  const analysis = useRaceStore((s) => s.analysis);
  const focusId = useRaceStore((s) => s.focusId);
  const mine = analysis?.alignment.laps.find((l) => l.lap.id === focusId);
  if (!analysis || !mine) return null;
  const againstId = analysis.control.get(mine.lap.id)?.[0]?.againstId;
  const other = analysis.alignment.laps.find((l) => l.lap.id === againstId) ?? analysis.alignment.laps.find((l) => l !== mine);
  return (
    <Section title={t('race.ui.influences.title')} defaultOpen>
      <InfluenceTable laps={other ? [mine, other] : [mine]} name={(l) => analysis.names.get(l.id) ?? ''} />
    </Section>
  );
}
