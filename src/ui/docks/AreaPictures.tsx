/**
 * DESIGN.md RA-25: the area page gives before it asks. What the areas do to the picture is three picture buttons
 * (whole map, only inside, everything but inside); the shapes are icons with their names as tooltips.
 */

import { t, useLang } from '../../i18n';
import type { DrawKind } from '../../volumes/store';
import type { VolumeFilter } from '../../volumes/volume';

const SHAPE_PATHS: Record<DrawKind, string> = {
  box: 'M4 6h12v9H4z',
  ngon: 'M10 3l6 3.5v7L10 17l-6-3.5v-7z',
  polygon: 'M3 8l6-5 8 4-2 9-9-1z',
  cylinder: 'M4 5.5c0-1.4 2.7-2.5 6-2.5s6 1.1 6 2.5v9c0 1.4-2.7 2.5-6 2.5s-6-1.1-6-2.5zM4 5.5c0 1.4 2.7 2.5 6 2.5s6-1.1 6-2.5',
  sphere: 'M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM3 10c0 1.7 3.1 3 7 3s7-1.3 7-3',
};

/** A shape's small picture, in the button colour. */
export function ShapeIcon({ kind }: { kind: DrawKind }) {
  return (
    <svg className="area-shape-icon" width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" aria-hidden="true">
      <path d={SHAPE_PATHS[kind]} />
    </svg>
  );
}

/** The map as a frame, the area as the shape in it: lit where the picture is drawn. */
function ShowIcon({ filter }: { filter: VolumeFilter }) {
  const lit = 'var(--accent)';
  return (
    <svg width="34" height="24" viewBox="0 0 34 24" aria-hidden="true">
      <rect x="1" y="1" width="32" height="22" rx="3" fill={filter === 'inside' ? 'none' : lit} fillOpacity={filter === 'inside' ? 0 : 0.45} stroke="currentColor" strokeOpacity="0.5" />
      <path d="M12 6l9 1 2 8-8 3-5-6z" fill={filter === 'outside' ? 'var(--panel)' : lit} fillOpacity={filter === 'outside' ? 1 : 0.9} stroke="currentColor" strokeWidth="1.2" />
    </svg>
  );
}

const SHOWS: VolumeFilter[] = ['off', 'inside', 'outside'];

/** Whole map, only inside, everything but inside: one click each, with the picture of it. */
export function AreaShowButtons({ value, onChange }: { value: VolumeFilter; onChange: (f: VolumeFilter) => void }) {
  useLang();
  return (
    <div className="area-show" role="radiogroup" aria-label={t('volumes.filter.label')} data-testid="area-show">
      {SHOWS.map((f) => (
        <button
          key={f}
          type="button"
          role="radio"
          aria-checked={value === f}
          className={value === f ? 'on' : ''}
          title={t(`volumes.filter.${f}Title`)}
          data-testid={`area-show-${f}`}
          onClick={() => onChange(f)}
        >
          <ShowIcon filter={f} />
          <span>{t(`volumes.filter.${f}`)}</span>
        </button>
      ))}
    </div>
  );
}
