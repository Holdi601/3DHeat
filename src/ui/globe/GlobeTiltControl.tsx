import { t, useLang } from '../../i18n';
import { useGlobeStore } from '../../globe/store';

/** The tilt of the tilted 3D view (camera.ts OBLIQUE_TILT), degrees. */
const OBLIQUE_DEG = 55;
const MAX_DEG = 80;

/**
 * The globe's tilt on the view itself: 2D (straight down) or 3D (tilted),
 * a slider for how far, and a compass that turns north back up. The camera
 * tips only as far as the height allows (camera.ts maxTilt): from space it
 * looks straight down, from a country's height down to the street it tips
 * fully. The tilt asked for is kept, so coming down shows it again.
 */
export function GlobeTiltControl() {
  useLang();
  const angles = useGlobeStore((s) => s.angles);
  const request = useGlobeStore((s) => s.requestView);
  const shown = Math.min(angles.tilt, angles.maxTilt);
  const tooHigh = angles.maxTilt < 2;
  const is3d = angles.tilt >= 5;
  const hint = tooHigh ? t('globe.tilt.tooHigh') : angles.tilt > angles.maxTilt + 1 ? t('globe.tilt.limited') : '';
  return (
    <div className="globe-tilt" role="group" aria-label={t('globe.tilt.label')}>
      <div className="globe-tilt-modes">
        <button type="button" className={is3d ? '' : 'on'} aria-pressed={!is3d} title={t('globe.tilt.flatTitle')} data-usage="globe:2d" onClick={() => request({ tilt: 0 })}>
          {t('globe.tilt.flat')}
        </button>
        <button type="button" className={is3d ? 'on' : ''} aria-pressed={is3d} title={t('globe.tilt.obliqueTitle')} data-usage="globe:3d" onClick={() => request({ tilt: Math.max(OBLIQUE_DEG, is3d ? angles.tilt : 0) })}>
          {t('globe.tilt.oblique')}
        </button>
      </div>
      <input
        type="range"
        className="globe-tilt-slider"
        min={0}
        max={MAX_DEG}
        step={1}
        value={angles.tilt}
        aria-label={t('globe.tilt.label')}
        aria-valuetext={t('globe.tilt.value', { deg: shown })}
        title={t('globe.tilt.sliderTitle')}
        data-usage="globe:tilt"
        onChange={(e) => request({ tilt: Number(e.target.value) })}
      />
      <div className="globe-tilt-value">{t('globe.tilt.value', { deg: shown })}</div>
      <button type="button" className="globe-compass" title={t('globe.tilt.north')} aria-label={t('globe.tilt.north')} data-usage="globe:north" onClick={() => request({ heading: 0 })}>
        <svg viewBox="0 0 24 24" width="22" height="22" style={{ transform: `rotate(${-angles.heading}deg)` }} aria-hidden="true">
          <path d="M12 3 16 12h-8Z" fill="#e5534b" />
          <path d="M12 21 8 12h8Z" fill="currentColor" opacity="0.7" />
        </svg>
      </button>
      {hint && <div className="globe-tilt-hint">{hint}</div>}
    </div>
  );
}
