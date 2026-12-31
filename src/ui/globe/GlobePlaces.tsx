import { useEffect, useMemo, useState } from 'react';
import { int, t, useLang } from '../../i18n';
import { globeData } from '../../globe/dataClient';
import { useGlobeLayers } from '../../globe/layerStore';
import { Section } from '../controls';
import { openData } from '../panels/OpenData';
import { flyToRegion, useRegions } from './GlobeCountries';
import { placesOf, type DataPlace } from './placesList';

/** The World map's list page: the places in the data, most rows first; a click flies there (DESIGN.md R3-5). */

const LIST = 80;

export function GlobePlaces() {
  useLang();
  const data = useGlobeLayers((s) => s.data);
  const totals = useGlobeLayers((s) => s.totals);
  const set = useGlobeLayers((s) => (s.countries.set === 'file' ? 'countries' : s.countries.set));
  const [found, setFound] = useState<{ places: DataPlace[]; none: number } | null>(null);
  const regions = useRegions(set, !!data);
  useEffect(() => {
    if (!data) return setFound(null);
    let live = true;
    // The rows the filters keep, counted per region off the frame path (the data worker).
    void globeData
      .latest('places', 'byRegion', { set, column: -1, all: false })
      .catch(() => null)
      .then((a) => {
        if (live) setFound(a ? { places: placesOf(a.ids, a.tallies), none: a.none.rows } : null);
      });
    return () => {
      live = false;
    };
  }, [data, totals, set]);
  const byId = useMemo(() => new Map((regions ?? []).map((r) => [r.id, r])), [regions]);
  const rows = (found?.places ?? []).flatMap((p) => (byId.has(p.id) ? [{ r: byId.get(p.id)!, n: p.rows }] : []));
  const top = Math.max(rows[0]?.n ?? 1, 1);
  return (
    <Section title={t('globe.places.title')} defaultOpen>
      {!data ? (
        <>
          {/* DESIGN.md RA-10: what to do, and the button to do it; no page that loads nothing. */}
          <p className="hint">{t('globe.places.empty')}</p>
          <button type="button" data-usage="globe:placesOpen" data-testid="globe-places-open" onClick={() => void openData(false)}>
            {t('app.empty.start.openFiles')}
          </button>
        </>
      ) : (
        <div className="globe-regions globe-ranks" data-testid="globe-places">
          <ul>
            {rows.slice(0, LIST).map(({ r, n }) => (
              <li key={r.id}>
                <button type="button" className="globe-region" title={t('globe.countries.fly', { name: r.name })} data-usage="globe:place" onClick={() => flyToRegion(r)}>
                  <b style={{ width: `${(n / top) * 100}%` }} />
                  <span>{r.name}</span>
                  <small>{int(n)}</small>
                </button>
              </li>
            ))}
          </ul>
          {found && !rows.length && <p className="hint">{t('globe.places.none')}</p>}
          {rows.length > LIST && <p className="hint">{t('globe.values.more', { n: rows.length - LIST })}</p>}
          {found && found.none > 0 && <p className="hint">{t('globe.places.outside', { n: int(found.none) })}</p>}
        </div>
      )}
    </Section>
  );
}
