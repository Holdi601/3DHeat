import { num, t, useLang } from '../../i18n';
import { atOther } from '../../globe/followView';
import { flyToBox } from '../../globe/layerActions';
import { playUnits, UNIT_SPEEDS, UNIT_TRAILS, unitsShown, useGlobeUnits } from '../../globe/unitsStore';
import { FOLLOW_MODES, useReplayStore, type FollowMode } from '../../state/replayStore';
import { useNearMiss } from '../../state/nearMissStore';
import { useStore } from '../../state/store';
import { useUnits } from '../../state/unitsStore';
import { formatDistance, formatIn } from '../../units/format';
import { Check, Segmented } from '../controls';
import { momentText } from './GlobePlay';

/**
 * The loaded recording on the World map: the switch, the time bar, what is
 * under the pointer, and its settings (src/globe/unitsLayer.ts draws it).
 */

const set = useGlobeUnits.getState().set;

/** Goes to where the recording is, and shows it. */
export function showRecording(): void {
  const r = useGlobeUnits.getState().recording;
  if (!r) return;
  set({ on: true, follow: false });
  flyToBox(r.box);
}

/** In the bar over the map: the recording on or off. */
export function RecordingButton() {
  useLang();
  const there = useGlobeUnits((s) => s.recording !== null);
  const on = useGlobeUnits((s) => s.on);
  if (!there) return null;
  return (
    <button type="button" className={on ? 'on' : ''} aria-pressed={on} title={t('globe.units.buttonTitle')} data-usage="globe:units" onClick={() => (on ? set({ on: false }) : showRecording())}>
      {t('globe.units.button')}
    </button>
  );
}

function ago(s: number): string {
  if (s < 0) return t('globe.units.trailNone');
  if (s === 0) return t('globe.units.trailAll');
  return s < 60 ? t('globe.play.seconds', { n: num(s) }) : t('globe.paths.minutes', { n: num(s / 60) });
}

/** The time bar of the recording. */
export function RecordingPlay() {
  useLang();
  const shown = useGlobeUnits(unitsShown);
  const { recording: r, at, playing, speed, trail, picked, follow } = useGlobeUnits();
  if (!shown || !r) return null;
  const say = t(playing ? 'globe.play.pause' : 'globe.play.go');
  return (
    <div className="globe-play" role="group" aria-label={t('globe.units.play')}>
      <button type="button" className="globe-play-go" aria-pressed={playing} title={say} aria-label={say} data-usage="globe:unitsPlay" onClick={() => playUnits()}>
        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
          <path d={playing ? 'M3 2h3v10H3zM8 2h3v10H8z' : 'M3 1.5v11l9-5.5z'} fill="currentColor" />
        </svg>
      </button>
      <output>{momentText(at, r.from, r.to)}</output>
      <input type="range" min={r.from} max={r.to} step={Math.max(0.05, (r.to - r.from) / 10_000)} value={at} aria-label={t('globe.play.when')} aria-valuetext={momentText(at, r.from, r.to)} onChange={(e) => set({ at: Number(e.target.value) })} />
      <select value={UNIT_SPEEDS.includes(speed) ? speed : ''} title={t('globe.play.speed')} aria-label={t('globe.play.speed')} onChange={(e) => set({ speed: Number(e.target.value) })}>
        {!UNIT_SPEEDS.includes(speed) && <option value="">{num(speed)}×</option>}
        {UNIT_SPEEDS.map((x) => (
          <option key={x} value={x}>
            {num(x)}×
          </option>
        ))}
      </select>
      <select value={trail} title={t('globe.units.trail')} aria-label={t('globe.units.trail')} onChange={(e) => set({ trail: Number(e.target.value) })}>
        {UNIT_TRAILS.map((x) => (
          <option key={x} value={x}>
            {ago(x)}
          </option>
        ))}
      </select>
      {picked !== null && (
        <button type="button" className={follow ? 'on' : ''} aria-pressed={follow} title={t('globe.units.followTitle')} data-usage="globe:unitsFollow" onClick={() => set({ follow: !follow })}>
          {t('globe.units.follow')}
        </button>
      )}
      {picked !== null && follow && <ViewPick />}
      <button type="button" title={t('globe.units.goTitle')} data-usage="globe:unitsGo" onClick={showRecording}>
        {t('globe.units.go')}
      </button>
    </div>
  );
}

/** From where the followed unit is seen, as in the Match tab: one choice for both. */
function ViewPick() {
  const mode = useReplayStore((s) => s.followMode);
  const target = useGlobeUnits((s) => s.target);
  const name = useStore((s) => (target === null ? '' : (s.dataset?.personLabels[target] ?? '')));
  return (
    <>
      <select value={mode} title={t(`replay.follow.${mode}Title`)} aria-label={t('docks.follow.camera')} data-usage="globe:unitsView" onChange={(e) => useReplayStore.getState().patchSaved({ followMode: e.target.value as FollowMode })}>
        {FOLLOW_MODES.map((m) => (
          <option key={m} value={m}>
            {t(`docks.follow.${m}`)}
          </option>
        ))}
      </select>
      {atOther(mode) &&
        (target === null ? (
          <span className="hint">{t('globe.units.pickOther')}</span>
        ) : (
          <button type="button" title={t('globe.units.otherOff')} data-usage="globe:unitsOther" onClick={() => set({ target: null })}>
            {t('globe.units.other', { name: name || t('globe.units.nameless') })} <span aria-hidden="true">×</span>
          </button>
        ))}
    </>
  );
}

/** What is known of the unit under the pointer. */
export function UnitHoverBox() {
  useLang();
  const h = useGlobeUnits((s) => s.hover);
  const picked = useGlobeUnits((s) => s.picked);
  const u = useUnits();
  if (!h) return null;
  return (
    <div className="globe-hover" style={{ left: h.x, top: h.y }}>
      <strong>{h.name || t('globe.units.nameless')}</strong>
      {h.type && <span>{h.type}</span>}
      <span>
        {t('globe.units.height', { h: formatDistance(h.height, u, 0) })}
        {Number.isFinite(h.speed) && ` · ${formatIn('speed', h.speed, u)}`}
      </span>
      <span className="dim">{t(picked === h.person ? 'globe.hover.unpick' : 'globe.units.pick')}</span>
    </div>
  );
}

/** The recording's settings in the side panel. */
export function RecordingControls() {
  useLang();
  const r = useGlobeUnits((s) => s.recording);
  const { on, names, shots, session } = useGlobeUnits();
  const hits = useStore((s) => s.team.hitMarks);
  const misses = useNearMiss((s) => s.matchMarks);
  if (!r) return <p className="hint">{t('globe.units.none')}</p>;
  return (
    <>
      <p className="hint">{t('globe.units.hint', { name: r.name })}</p>
      <Segmented
        value={on ? 'on' : 'off'}
        options={[
          { value: 'on', label: t('globe.units.show') },
          { value: 'off', label: t('globe.units.hide') },
        ]}
        onChange={(v) => set({ on: v === 'on' })}
      />
      {r.matches.length > 1 && (
        <div className="field">
          <div className="label">
            <span>{t('globe.units.match')}</span>
          </div>
          <select value={session} aria-label={t('globe.units.match')} data-usage="globe:unitsMatch" onChange={(e) => set({ session: Number(e.target.value) })}>
            {r.matches.map((m, i) => (
              <option key={i} value={i}>
                {m || `${i + 1}`}
              </option>
            ))}
          </select>
        </div>
      )}
      <Check label={t('globe.units.names')} checked={names} onChange={(v) => set({ names: v })} />
      <Check label={t('globe.units.shots')} checked={shots} onChange={(v) => set({ shots: v })} />
      <Check label={t('far.hitMarks')} title={t('far.hitMarksTitle')} checked={hits} onChange={(v) => useStore.getState().patchTeam({ hitMarks: v })} />
      <Check label={t('nearmiss.match.show')} title={t('nearmiss.match.showTitle')} checked={misses} onChange={(v) => useNearMiss.getState().set({ matchMarks: v })} />
      <p className="hint">{t('globe.units.ground')}</p>
    </>
  );
}
