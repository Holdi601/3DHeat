import { useState } from 'react';
import { certaintySentence, gridIndex, lapName, offBy, stepSentence, type Coach, type CoachCorner, type CoachMissing, type CoachSetupChange } from '../../race/coach';
import { formatLapTime } from '../../race/lap';
import { judgedLap, lapCalled, lineSentence, mostToGain, otherLaps, quickerSentence, quickerThere, thumbSentence } from '../../race/quicker';
import { rgbCss } from '../../race/geometry';
import { useRaceStore } from '../../state/raceStore';
import { Section } from '../controls';
import { useEngine } from '../EngineContext';
import { int, num, t } from '../../i18n';
import { lineUpAt } from './actions';
import { FindBestLap, useCanFind } from './FindBestLap';
import { rich, secs } from './RacePanel';

const DRIVER = rgbCss([0.95, 0.55, 0.25]);
const LINE = rgbCss([0.35, 0.65, 0.95]);
const MEASURED = rgbCss([0.35, 0.8, 0.55]);
const CALCULATED = rgbCss([0.55, 0.6, 0.66]);
/** Corners shown at once: a driver can work on a few, not on all. */
const FIRST = 3;

function setupName(c: CoachSetupChange): string {
  switch (c.kind) {
    case 'wing':
      return t('race.ui.coach.setup.wing');
    case 'antiRollFront':
      return t('race.ui.coach.setup.antiRollFront');
    case 'antiRollRear':
      return t('race.ui.coach.setup.antiRollRear');
    case 'brakeBias':
      return t('race.ui.coach.setup.brakeBias');
    case 'finalDrive':
      return t('race.ui.coach.setup.finalDrive');
  }
}

function missingText(kind: CoachMissing): string {
  switch (kind) {
    case 'setup':
      return t('race.ui.coach.missing.setup');
    case 'setupGuessed':
      return t('race.ui.coach.missing.setupGuessed');
    case 'fuel':
      return t('race.ui.coach.missing.fuel');
    case 'tyres':
      return t('race.ui.coach.missing.tyres');
    case 'compound':
      return t('race.ui.coach.missing.compound');
    case 'crew':
      return t('race.ui.coach.missing.crew');
    case 'trackGrip':
      return t('race.ui.coach.missing.trackGrip');
    case 'air':
      return t('race.ui.coach.missing.air');
    case 'driver':
    case 'car':
    case 'parts':
    case 'wet':
    case 'damage':
    case 'ownLaps':
    case 'gap':
      return '';
  }
}

/** What is about the simulation, or moves the best lap one way only: a sentence of its own. */
export function aboutTheCar(m: Coach['missing'][number]): string {
  const seconds = num(m.seconds, 2);
  if (m.kind === 'driver') return t('race.ui.coach.missing.driver', { seconds });
  if (m.kind === 'car') return t('race.ui.coach.missing.car', { seconds });
  if (m.kind === 'wet') return t('race.ui.coach.missing.wet', { seconds });
  if (m.kind === 'damage') return t('race.ui.coach.missing.damage');
  if (m.kind === 'ownLaps') return t('race.ui.coach.missing.ownLaps', { seconds });
  if (m.kind === 'gap') return t('race.ui.coach.missing.gap', { corners: (m.corners ?? []).join(', ') });
  const parts = (m.parts ?? []).map((p) => (p === 'hybrid' ? t('race.ui.coach.missing.parts.hybrid') : p === 'drs' ? t('race.ui.coach.missing.parts.drs') : t('race.ui.coach.missing.parts.movingWings')));
  return t('race.ui.coach.missing.parts', { parts: parts.join(', '), seconds });
}

/** What the car carried or drove on, and what it cost the best lap. Says so when no real lap confirmed the time. */
export function influenceSentence(i: Coach['influences'][number]): string {
  return i.checked ? influenceCost(i) : `${influenceCost(i)} ${t('race.ui.coach.influence.unchecked')}`;
}

function influenceCost(i: Coach['influences'][number]): string {
  const seconds = num(i.seconds, 2);
  const less = num((1 - (i.factor ?? 1)) * 100, 1);
  if (i.id === 'fuel') return t('race.ui.coach.influence.fuel', { litres: num(i.level ?? 0, 0), seconds });
  if (i.id === 'tyre-temp') return t('race.ui.coach.influence.tyreTemp', { percent: less, seconds });
  if (i.id === 'tyre-pressure') return t('race.ui.coach.influence.tyrePressure', { percent: less, seconds });
  return t('race.ui.coach.influence.trackGrip', { percent: less, seconds });
}

/** In a list: the driver, or the lap's number. */
const plainName = (name: string) => (/^#\d+$/.test(name) ? lapName(name) : name);

/** A setup value, without digits nobody can set. */
const value = (x: number, unit: string) => `${num(x, Math.abs(x) >= 100 ? 0 : 2)}${unit ? ` ${unit}` : ''}`;

export function CornerRow({ coach, k, rank, top, open, onOpen, quicker, gain, line, basis }: { coach: Coach; k: CoachCorner; rank: number; top: number; open: boolean; onOpen: () => void; quicker?: string; gain?: number; line?: string; basis?: boolean }) {
  // The time the row is sorted by: what another lap really gained here, else what the simulation sees.
  const time = gain ?? Math.max(0, k.seconds - k.best);
  return (
    <button className={`finding ${k.next ? 'loss' : 'even'}${open ? ' on' : ''}`} onClick={onOpen} aria-expanded={open} title={t('race.ui.finding.replay')}>
      <span className="rank">{rank}</span>
      <span className="finding-main">
        <span className="finding-title">{quicker ?? (k.next ? thumbSentence(k.corner) : stepSentence(coach, k))}</span>
        {quicker && line && <span className="finding-line">{line}</span>}
        {quicker && <span className="finding-line">{t('race.ui.coach.basis.measured')}</span>}
        {!quicker && k.next && <span className="finding-line">{basis ? t('race.ui.coach.basis.thumb') : t('race.ui.coach.basis.thumbOnly')}</span>}
        {open && (
          <>
            <ul className="finding-details">
              <li>{t('race.ui.coach.split', { best: num(k.best, 2), name: lapName(coach.driver), seconds: num(k.seconds, 2) })}</li>
              {Math.abs(k.driver) >= 0.005 && <li>{k.driver > 0 ? t('race.ui.coach.driverPart', { seconds: num(k.driver, 2) }) : t('race.ui.coach.driverFaster', { name: lapName(coach.driver), seconds: num(-k.driver, 2) })}</li>}
              {Math.abs(k.line) >= 0.005 && <li>{k.line > 0 ? t('race.ui.coach.linePart', { seconds: num(k.line, 2) }) : t('race.ui.coach.lineCosts', { seconds: num(-k.line, 2) })}</li>}
            </ul>
            {k.next && <span className="finding-line">{t('race.ui.coach.basis.also', { text: stepSentence(coach, k) })}</span>}
            <span className="finding-line">{certaintySentence(k)}</span>
            {k.unsure >= 0.02 && <span className="finding-line">{t('race.ui.coach.unsure', { seconds: num(k.unsure, 2) })}</span>}
            {k.unproven >= 0.02 && <span className="finding-line">{t('race.ui.coach.unproven', { seconds: num(k.unproven, 2) })}</span>}
          </>
        )}
      </span>
      <span className="finding-cost" title={gain === undefined ? t('race.ui.coach.gapTitle') : quicker}>
        <span className="mono">{secs(time)}</span>
        <span className="cost-bar">
          <i style={{ width: `${Math.max(4, (time / top) * 100)}%`, background: gain === undefined ? CALCULATED : MEASURED }} />
        </span>
        <span className="chip">{gain === undefined ? t('race.ui.coach.chip.calculated') : t('race.ui.coach.chip.measured')}</span>
      </span>
    </button>
  );
}

/** What a lap simulation says of the lap it was made for, corner by corner. Only shown with such a file loaded. */
export function CoachSection() {
  const lap = useRaceStore((s) => s.laps.filter((l) => l.coach && !s.hidden[l.id]).at(-1) ?? s.laps.filter((l) => l.coach).at(-1));
  const analysis = useRaceStore((s) => s.analysis);
  const engine = useEngine();
  const [open, setOpen] = useState<number | null>(null);
  const [all, setAll] = useState(false);
  const canFind = useCanFind();
  const coach = lap?.coach;
  if (!coach || !analysis)
    return canFind ? (
      <Section title={t('race.ui.coach.title')} defaultOpen>
        <FindBestLap />
      </Section>
    ) : null;
  const driver = coach.corners.reduce((s, k) => s + k.driver, 0);
  const line = coach.corners.reduce((s, k) => s + k.line, 0);
  const mine = judgedLap(analysis.alignment, coach);
  const driven = new Map(coach.corners.map((k) => [k.corner, mine && quickerThere(analysis.alignment, mine, k)]));
  const ranked = mostToGain(coach, (k) => driven.get(k.corner));
  const top = Math.max(1e-3, ...coach.corners.map((k) => driven.get(k.corner)?.seconds ?? k.seconds - k.best));
  // What other laps really gained in the corners shown first, and in how many of them.
  const together = ranked.slice(0, FIRST).reduce((s, k) => s + (driven.get(k.corner)?.seconds ?? 0), 0);
  // Every corner at its quickest, as really driven: the corners cover the whole lap.
  const ideal = coach.seconds - coach.corners.reduce((s, k) => s + (driven.get(k.corner)?.seconds ?? 0), 0);
  const gained = ranked.slice(0, FIRST).filter((k) => driven.get(k.corner)).length;
  const off = offBy(coach);
  const quicker = (k: CoachCorner) => {
    const q = driven.get(k.corner);
    return q && { gain: q.seconds, quicker: quickerSentence(q, k.corner, lapCalled(q.lap, analysis.names.get(q.lap.id))), line: lineSentence(q) };
  };
  const missing = coach.missing.filter((m) => missingText(m.kind));
  const others = coach.missing.filter((m) => !missingText(m.kind));
  const show = (k: CoachCorner) => {
    setOpen(open === k.corner ? null : k.corner);
    if (open === k.corner) return;
    const a = analysis.alignment;
    const step = a.grid[1] - a.grid[0];
    lineUpAt(Math.max(0, gridIndex(a, k.start) * step - 40));
    if (!useRaceStore.getState().follow) {
      const r = Math.hypot(k.end[0] - k.start[0], k.end[2] - k.start[2]) / 2;
      engine?.frameAround(k.middle[0], k.middle[1], k.middle[2], Math.min(250, Math.max(60, r)));
    }
    useRaceStore.getState().patchReplay({ playing: true });
  };
  const simulated = (
    <>
      <div className="insight-head">
        <div>
          <div className="stat-label">{t('race.ui.coach.head', { best: formatLapTime(coach.best), name: lapName(coach.driver), seconds: formatLapTime(coach.seconds) })}</div>
          <div className="stat-value mono">
            {secs(coach.seconds - coach.best)}
            {off >= 0.05 && <small className="give">{t('race.ui.coach.giveOrTake', { seconds: num(off, 1) })}</small>}
          </div>
        </div>
        <div className="stat-side">
          <div>{rich('race.ui.coach.driving', { time: <span className="mono">{secs(driver)}</span> })}</div>
          <div>{rich('race.ui.coach.line', { time: <span className="mono">{secs(line)}</span> })}</div>
        </div>
      </div>
      <div className="breakdown">
        <i style={{ flex: Math.max(0, driver), background: DRIVER }} />
        <i style={{ flex: Math.max(0, line), background: LINE }} />
      </div>
    </>
  );
  return (
    <Section title={t('race.ui.coach.title')} defaultOpen>
      {together >= 0.05 ? (
        <div className="insight-head">
          <div>
            <div className="stat-label">{t('race.ui.coach.together', { count: gained })}</div>
            <div className="stat-value mono">{secs(together)}</div>
            <div className="hint">{t('race.ui.coach.ideal', { time: formatLapTime(ideal) })}</div>
          </div>
        </div>
      ) : (
        simulated
      )}
      {mine && otherLaps(analysis.alignment, mine) === 0 && <div className="hint">{t('race.ui.coach.oneLap')}</div>}
      {ranked.length > FIRST && <div className="stat-label">{t('race.ui.coach.three')}</div>}
      <div className="findings">
        {ranked.slice(0, all ? undefined : FIRST).map((k, i) => (
          <CornerRow key={k.corner} coach={coach} k={k} rank={i + 1} top={top} open={open === k.corner} onOpen={() => show(k)} {...quicker(k)} basis={!!mine} />
        ))}
      </div>
      {ranked.length > FIRST && (
        <button type="button" className="link" onClick={() => setAll(!all)}>
          {all ? t('race.ui.coach.fewer') : t('race.ui.coach.all', { count: int(ranked.length) })}
        </button>
      )}
      {together >= 0.05 && simulated}
      {coach.setup && coach.setup.changes.length > 0 && (
        <div className="hint">
          {t('race.ui.coach.setup.try', { seconds: num(coach.setup.gain, 2) })}{' '}
          {coach.setup.changes.map((c) => t('race.ui.coach.setup.change', { item: setupName(c), from: value(c.from, c.unit), to: value(c.to, c.unit) })).join('; ')}
          {'. '}
          {coach.setup.known ? t('race.ui.coach.setup.simulated') : coach.setup.guessed ? t('race.ui.coach.setup.guessed') : t('race.ui.coach.setup.unknown')}
        </div>
      )}
      {coach.influences.length > 0 && (
        <ul className="finding-details" data-testid="coach-influences">
          {coach.influences.map((i) => (
            <li key={i.id}>{influenceSentence(i)}</li>
          ))}
        </ul>
      )}
      {missing.length > 0 && (
        <div className="hint">
          {t('race.ui.coach.missing', { items: missing.map((m) => missingText(m.kind)).join(', '), seconds: num(Math.hypot(...missing.map((m) => m.seconds)), 2) })}
        </div>
      )}
      {others.map((m) => (
        <div key={m.kind} className="hint">
          {aboutTheCar(m)}
        </div>
      ))}
      <div className="hint">
        {coach.best - coach.paper >= 0.05 && <>{t('race.ui.coach.paper', { seconds: num(coach.best - coach.paper, 2) })} </>}
        {t('race.ui.coach.checked')}
      </div>
      <ul className="finding-details">
        {coach.laps.map((l, i) => (
          <li key={i}>{l.level ? t('race.ui.coach.lapLevel', { name: plainName(l.name), time: formatLapTime(l.seconds), level: l.level }) : t('race.ui.coach.lap', { name: plainName(l.name), time: formatLapTime(l.seconds) })}</li>
        ))}
      </ul>
      {canFind && <FindBestLap />}
    </Section>
  );
}
