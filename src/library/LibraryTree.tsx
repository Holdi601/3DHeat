/**
 * The Library's tree at the left in the new layout: every map with its modes
 * and types and how many matches each has. A click shows only that part in the
 * table; the same click again, or "All matches", everything.
 */

import { useMemo, useState } from 'react';
import { int, t, useLang } from '../i18n';
import type { Filter } from './api';
import { gameName } from './games';
import type { MapGroups } from './groups';
import { useLibrary } from './store';
import { found, mapKey, ordered, type TreeOrder } from './table';
import { useCurrentMap, useMaps, useTable } from './tableStore';
import { plainMap } from './plain';

/** Maps listed before "n more maps". */
const FIRST = 12;
/** With more lines than this only the map picked, or open in the view, shows its modes. */
const ALL_OPEN = 40;

const DAY = 86_400_000;

export function LibraryTree() {
  useLibrary((s) => s.names); // draws again when the maps' names for showing arrive (plain.ts)
  useLang();
  const filter = useLibrary((s) => s.filter);
  const setFilter = useLibrary((s) => s.setFilter);
  const patch = useLibrary((s) => s.patchFilter);
  const order = useTable((s) => s.order);
  const [find, setFind] = useState('');
  const [whole, setWhole] = useState(false);
  // The tree keeps every map while one of them is picked.
  const rest = useMemo(() => ({ ...filter, game: undefined, map: undefined, mode: undefined, type: undefined }) as Filter, [filter]);
  const maps = useMaps(rest);
  const current = useCurrentMap(maps);
  const list = useMemo(() => found(ordered(maps ?? [], order), find, (m) => gameName(m.game)), [maps, order, find]);
  const lines = list.reduce((a, m) => a + 1 + m.modes.reduce((b, x) => b + 1 + x.groups.length, 0), 0);
  const total = (maps ?? []).reduce((a, m) => a + m.count, 0);
  const at = { game: filter.game?.[0], map: filter.map?.[0], mode: filter.mode?.[0], type: filter.type?.[0] };
  const picked = (m: MapGroups, mode?: string | null, type?: string | null) =>
    filter.map?.length === 1 && at.map === (m.map ?? '') && at.game === (m.game ?? '') && at.mode === (mode === undefined ? undefined : (mode ?? '')) && at.type === (type === undefined ? undefined : (type ?? ''));
  const show = (m: MapGroups, mode?: string | null, type?: string | null) =>
    patch(picked(m, mode, type) ? { game: undefined, map: undefined, mode: undefined, type: undefined } : { game: [m.game ?? ''], map: [m.map ?? ''], mode: mode === undefined ? undefined : [mode ?? ''], type: type === undefined ? undefined : [type ?? ''] });
  const line = (key: string, level: string, name: string, n: number, on: boolean, go: () => void, tip = name) => (
    <button key={key} type="button" className={`lib-tree-line ${level}${on ? ' on' : ''}`} aria-pressed={on} title={tip} data-usage={`lib:tree.${level}`} data-testid={`lib-tree-${level}`} onClick={go}>
      <span>{name}</span>
      <small>{int(n)}</small>
    </button>
  );
  const shown = whole || find ? list : list.slice(0, FIRST);
  const none = !Object.values(filter).some((v) => (Array.isArray(v) ? v.length : v !== undefined && v !== ''));
  // From the start of a day: the same address all day, so nothing is asked again.
  const week = Math.floor(Date.now() / DAY) * DAY - 6 * DAY;
  return (
    <nav className="lib-tree" aria-label={t('library.tree.label')} data-testid="lib-tree">
      {line('all', 'quick', t('library.tree.all'), total, none, () => setFilter({}))}
      <button type="button" className={`lib-tree-line quick${filter.from === week ? ' on' : ''}`} aria-pressed={filter.from === week} data-usage="lib:tree.week" onClick={() => patch({ from: filter.from === week ? undefined : week })}>
        <span>{t('library.tree.week')}</span>
      </button>
      <button type="button" className={`lib-tree-line quick${filter.flag === 1 ? ' on' : ''}`} aria-pressed={filter.flag === 1} data-usage="lib:tree.picks" onClick={() => patch({ flag: filter.flag === 1 ? undefined : 1 })}>
        <span>{t('library.tree.picks')}</span>
      </button>
      <div className="lib-side-title">
        <span>{t('library.tree.title')}</span>
      </div>
      {(maps?.length ?? 0) > FIRST && (
        <input
          type="search"
          value={find}
          placeholder={t('library.tree.find')}
          aria-label={t('library.tree.find')}
          onChange={(e) => setFind(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Escape' || !find) return;
            e.stopPropagation();
            setFind('');
          }}
        />
      )}
      {(maps?.length ?? 0) > 1 && (
        <label className="lib-pick wide">
          <span>{t('library.tree.order')}</span>
          <select value={order} onChange={(e) => useTable.getState().setOrder(e.target.value as TreeOrder)} data-usage="lib:tree.order">
            {(['most', 'last', 'name'] as const).map((o) => (
              <option key={o} value={o}>
                {t(`library.tree.order.${o}`)}
              </option>
            ))}
          </select>
        </label>
      )}
      {shown.map((m) => {
        const key = mapKey(m);
        const open = !!find || lines <= ALL_OPEN || key === current || (filter.map?.length === 1 && at.map === (m.map ?? '') && at.game === (m.game ?? ''));
        const map = plainMap(m.game, m.map) ?? t('library.group.noMap');
        return (
          <div key={key}>
            {line(key, 'map', map, m.count, picked(m), () => show(m), `${map} · ${gameName(m.game)}`)}
            {open &&
              m.modes.map((mode) => (
                <div key={mode.mode ?? ''}>
                  {line(`${key}m`, 'mode', mode.mode ?? t('library.group.noMode'), mode.count, picked(m, mode.mode), () => show(m, mode.mode))}
                  {(mode.groups.length > 1 || mode.groups[0].type !== null) && mode.groups.map((g) => line(`${key}${g.type ?? ''}`, 'type', g.type ?? t('library.group.noType'), g.count, picked(m, mode.mode, g.type), () => show(m, mode.mode, g.type)))}
                </div>
              ))}
          </div>
        );
      })}
      {shown.length < list.length && (
        <button type="button" className="lib-link" onClick={() => setWhole(true)} data-usage="lib:tree.more">
          {t('library.tree.more', { count: list.length - shown.length })}
        </button>
      )}
      {find && !list.length && <p className="lib-hint">{t('library.tree.nothing')}</p>}
    </nav>
  );
}
