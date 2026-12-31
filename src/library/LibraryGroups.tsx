/**
 * The Library in groups: map, mode, type. One button per level opens all of it
 * as one heat map: a map mixes its modes, a mode its types. A name shows its
 * matches in the grid.
 */

import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { t, useLang } from '../i18n';
import { lib, type Filter, type Group } from './api';
import { gameMark, gameName, hours, size } from './games';
import { byMap, groupFilter, openTogether, type MapGroups } from './groups';
import { useLibrary } from './store';
import { plainMap } from './plain';

type Part = Pick<Group, 'count' | 'bytes' | 'seconds'>;

function Line({ level, name, of, pick, children }: { level: 'map' | 'mode' | 'type'; name: string; of: Part; pick: Filter; children?: ReactNode }) {
  const show = () => {
    const s = useLibrary.getState();
    s.setLayout('grid');
    s.setFilter(pick);
  };
  return (
    <div className={`lib-group-row ${level}`}>
      <span className="lib-group-head">
        {children}
        <button type="button" className="lib-group-name" onClick={show} title={t('library.group.show')}>
          {name}
        </button>
        <span className="lib-hint">
          {t('library.group.matches', { count: of.count })} · {size(of.bytes)}
          {of.seconds > 0 ? ` · ${t('library.status.hours', { hours: hours(of.seconds) })}` : ''}
        </span>
      </span>
      <button type="button" className="lib-link" onClick={() => void openTogether(pick)} data-usage={level === 'map' ? 'cmd:lib.openMap' : 'cmd:lib.openGroup'}>
        {t('library.group.openAll', { count: of.count })}
      </button>
    </div>
  );
}

export function MapSection({ m }: { m: MapGroups }) {
  const filter = useLibrary((s) => s.filter);
  const { mark, hue } = gameMark(m.game);
  const map = plainMap(m.game, m.map) ?? t('library.group.noMap');
  const badge = (
    <span className="lib-badge" style={{ ['--hue' as string]: String(hue) }} title={gameName(m.game)}>
      {mark}
    </span>
  );
  return (
    <section className="lib-group" data-map={m.map ?? ''}>
      {/* A level with one thing in it has no line of its own: it would open the same twice. */}
      {m.modes.length > 1 && (
        <Line level="map" name={map} of={m} pick={groupFilter(filter, { game: m.game, map: m.map })}>
          {badge}
        </Line>
      )}
      {m.modes.map((mode) => {
        const one = mode.groups.length === 1 ? mode.groups[0] : null;
        const name = [map, mode.mode ?? t('library.group.noMode'), ...(one?.type ? [one.type] : [])].join(' › ');
        return (
          <Fragment key={mode.mode ?? ''}>
            <Line level="mode" name={name} of={mode} pick={groupFilter(filter, one ?? { game: m.game, map: m.map, mode: mode.mode })}>
              {badge}
            </Line>
            {!one && mode.groups.map((g) => <Line key={g.type ?? ''} level="type" name={g.type ?? t('library.group.noType')} of={g} pick={groupFilter(filter, g)} />)}
          </Fragment>
        );
      })}
    </section>
  );
}

export function LibraryGroups() {
  useLibrary((s) => s.names); // draws again when the maps' names for showing arrive (plain.ts)
  useLang();
  const filter = useLibrary((s) => s.filter);
  // The filters' counts come again with every change of the catalogue: so do the groups.
  const facets = useLibrary((s) => s.facets);
  const [groups, setGroups] = useState<Group[] | null>(null);
  useEffect(() => {
    let live = true;
    lib
      .groups(filter)
      .then((r) => live && setGroups(r.groups))
      .catch(() => live && setGroups([]));
    return () => {
      live = false;
    };
  }, [filter, facets]);
  if (!groups) return <div className="lib-pane-msg">{t('library.loading')}</div>;
  return (
    <div className="lib-groups" role="region" aria-label={t('library.layoutGroups')}>
      <p className="lib-hint">{groups.length ? t('library.group.hint') : t('library.group.none')}</p>
      {byMap(groups).map((m) => (
        <MapSection key={`${m.game ?? ''}/${m.map ?? ''}`} m={m} />
      ))}
    </div>
  );
}
