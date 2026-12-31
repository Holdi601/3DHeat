/**
 * The Library in the new layout: the matches as a table under their map, mode
 * and type. A tick box and "Open all as a heat map" stand on each level; a big
 * library starts folded, one line a map, and only the rows in sight are built.
 * What a click opens is `groups.ts`, where every line lies is `table.ts`.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { int, t, useLang } from '../i18n';
import { Icon } from '../ui/shell/Icon';
import type { FacetValue, Filter, Group, Item } from './api';
import { date, gameName, length } from './games';
import { groupFilter, openTogether, type MapGroups } from './groups';
import { openItems } from './open';
import { useLibrary } from './store';
import { eventShort, firstLine, HEIGHT, layOut, mapKey, matchName, ordered, pickedOf, rowsIn, tickOf, type Line, type Picked } from './table';
import { know, tickGroups, useCurrentMap, useMaps, useRows, useTable } from './tableStore';
import { plainMap } from './plain';

/** A filter of the row above the table: one value of a kind, or all. */
function Pick({ dim }: { dim: 'type' | 'event' | 'team' }) {
  const facets = useLibrary((s) => s.facets);
  const filter = useLibrary((s) => s.filter);
  const patch = useLibrary((s) => s.patchFilter);
  const values = ((facets?.[dim] as FacetValue[] | undefined) ?? []).filter((x) => x.v !== '');
  const on = filter[dim] ?? [];
  if (!values.length && !on.length) return null;
  return (
    <label className={`lib-pick${on.length ? ' on' : ''}`}>
      <span>{t(`library.facet.${dim}`)}</span>
      <select value={on.length > 1 ? '\n' : (on[0] ?? '')} onChange={(e) => patch({ [dim]: e.target.value ? [e.target.value] : undefined })} data-usage={`lib:filter.${dim}`} data-testid={`lib-pick-${dim}`}>
        <option value="">{t('library.table.all')}</option>
        {on.length > 1 && (
          <option value={'\n'} disabled>
            {t('library.table.several', { count: on.length })}
          </option>
        )}
        {[...values.map((x) => ({ v: String(x.v), n: x.n })), ...on.filter((v) => v && !values.some((x) => x.v === v)).map((v) => ({ v, n: 0 }))].map((x) => (
          <option key={x.v} value={x.v}>
            {x.v} ({int(x.n)})
          </option>
        ))}
      </select>
    </label>
  );
}

/** "10 picked on Demo valley › Conquest · 2 types". */
export function pickedWords(p: Picked): string {
  if (!p.n) return '';
  const n = t('library.table.picked', { count: p.n });
  if (p.maps.size !== 1) return n;
  const [, map] = JSON.parse([...p.maps][0]) as (string | null)[];
  const [, , mode] = JSON.parse([...p.modes][0]) as (string | null)[];
  const where = [map ?? t('library.group.noMap'), ...(p.modes.size === 1 && mode ? [mode] : [])].join(' › ');
  const mixed = [...(p.modes.size > 1 ? [t('library.table.modes', { count: p.modes.size })] : []), ...(p.types.size > 1 ? [t('library.table.types', { count: p.types.size })] : [])].join(', ');
  return [t('library.table.pickedOn', { picked: n, where }), mixed].filter(Boolean).join(' · ');
}

/** The modes picked together, by name; empty while there is one. */
export function mixedModes(p: Picked): string[] {
  if (p.maps.size !== 1 || p.modes.size < 2) return [];
  return [...p.modes].map((k) => (JSON.parse(k) as (string | null)[])[2] ?? t('library.group.noMode'));
}

function Tick({ state, off, label, onTick }: { state: 'all' | 'some' | 'none'; off: boolean; label: string; onTick: (on: boolean) => void }) {
  return (
    <input
      type="checkbox"
      checked={state === 'all'}
      ref={(el) => {
        if (el) el.indeterminate = state === 'some';
      }}
      disabled={off}
      aria-label={label}
      title={off ? t('library.table.oneMap') : label}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => onTick(e.target.checked)}
    />
  );
}

const COLUMNS = [
  ['name', 'match'],
  ['event', 'event'],
  ['started', 'when'],
  ['outcome', 'result'],
  ['duration', 'length'],
  ['rows', 'moments'],
] as const;

export function LibraryTable() {
  useLibrary((s) => s.names); // draws again when the maps' names for showing arrive (plain.ts)
  useLang();
  const filter = useLibrary((s) => s.filter);
  const sort = useLibrary((s) => s.sort);
  const desc = useLibrary((s) => s.desc);
  const setSort = useLibrary((s) => s.setSort);
  const selected = useLibrary((s) => s.selected);
  const events = useLibrary((s) => ((s.facets?.event as FacetValue[] | undefined) ?? []).some((x) => x.v !== ''));
  const { by, whole, order, of } = useTable();
  const all = useMaps(filter);
  const current = useCurrentMap(all);
  const maps = useMemo(() => (all ? ordered(all, order) : null), [all, order]);
  const { lines, height, total } = useMemo(() => layOut(maps ?? [], { by, whole, current }), [maps, by, whole, current]);
  const picked = useMemo(() => pickedOf(selected, of), [selected, of]);
  // One heat map shows one map: the others cannot be ticked in addition.
  const only = picked.maps.size === 1 ? [...picked.maps][0] : null;
  const mixed = mixedModes(picked);
  const { row, want } = useRows(filter, sort, desc);

  const scroller = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, h: 600 });
  const look = useCallback(() => {
    const el = scroller.current;
    if (el) setView((v) => (v.top === el.scrollTop && v.h === el.clientHeight ? v : { top: el.scrollTop, h: el.clientHeight }));
  }, []);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    look();
    const o = new ResizeObserver(look);
    o.observe(el);
    return () => o.disconnect();
  }, [look, maps === null]);

  const from = firstLine(lines, view.top - 200);
  const to = firstLine(lines, view.top + view.h + 200) + 1;
  const shown = lines.slice(from, to);
  // The rows in sight, and a few above and below.
  useEffect(() => {
    for (const l of shown) if (l.kind === 'rows') want(l.leaf, ...rowsIn(l, view.top - 400, view.top + view.h + 400));
  });

  if (!maps) return <div className="lib-pane-msg">{t('library.loading')}</div>;
  const here = lines[firstLine(lines, view.top)];
  return (
    <div className={`lib-table${events ? ' events' : ''}`} role="region" aria-label={t('library.layoutGroups')} data-testid="lib-table">
      <div className="lib-table-bar">
        <Pick dim="type" />
        <Pick dim="event" />
        {(events || !!filter.team?.length) && <Pick dim="team" />}
        <span className="lib-picked" data-testid="lib-picked">
          {pickedWords(picked)}
        </span>
        {only && maps.length > 1 && (
          <span className="lib-hint" title={t('library.table.oneMap')}>
            {t('library.table.oneMap')}
          </span>
        )}
      </div>
      {mixed.length > 1 && (
        <p className="lib-mixed" role="status" data-testid="lib-mixed">
          <b>{t('library.table.mixed', { modes: mixed.join(' + ') })}</b> {t('library.table.mixedWhy')}
        </p>
      )}
      <div className="lib-table-head" role="row">
        <span />
        {COLUMNS.map(([key, word]) =>
          key === 'event' && !events ? null : (
            <button key={key} type="button" className={`c-${word}${sort === key ? ' on' : ''}`} aria-label={t(`library.table.${word}`)} title={word === 'moments' ? `${t('library.table.momentsWhy')}\n${t('library.table.sort')}` : t('library.table.sort')} data-usage={`lib:sort.${key}`} onClick={() => setSort(key, sort === key ? !desc : key !== 'name' && key !== 'event' && key !== 'outcome')}>
              {t(`library.table.${word}`)}
              {sort === key && <span aria-hidden="true">{desc ? ' ↓' : ' ↑'}</span>}
            </button>
          ),
        )}
      </div>
      <div className="lib-table-scroll" ref={scroller} onScroll={look} tabIndex={0} data-testid="lib-table-scroll">
        {here?.kind === 'rows' && here.y < view.top && (
          <div className="lib-stuck" data-testid="lib-stuck">
            <span>
              <b>{here.leaf.type ?? here.leaf.mode ?? here.leaf.map}</b> {t('library.group.matches', { count: here.leaf.count })}
              {' · '}
              {t('library.table.inSight', { from: rowsIn(here, view.top + 30, view.top + view.h)[0] + 1, to: rowsIn(here, view.top, view.top + view.h)[1] })}
            </span>
          </div>
        )}
        {!total && <p className="lib-hint">{t('library.group.none')}</p>}
        <div style={{ position: 'relative', height }}>
          {shown.map((l) => (
            <LineOf key={`${l.kind}:${l.key}`} l={l} filter={filter} picked={picked} off={!!only && mapKey(l.m) !== only} view={view} row={row} events={events} />
          ))}
        </div>
      </div>
    </div>
  );
}

const place = (y: number, h: number) => ({ top: y, height: h });

function LineOf({ l, filter, picked, off, view, row, events }: { l: Line; filter: Filter; picked: Picked; off: boolean; view: { top: number; h: number }; row: (g: Group, i: number) => Item | undefined; events: boolean }) {
  const { fold, showWhole } = useTable.getState();
  if (l.kind === 'more')
    return (
      <button type="button" className={`lib-more${off ? ' off' : ''}`} style={place(l.y, l.h)} onClick={() => showWhole(l.key)} data-usage="lib:moreRows">
        {t('library.table.more', { count: l.count })}
      </button>
    );
  if (l.kind === 'rows') {
    const [a, b] = rowsIn(l, view.top - 200, view.top + view.h + 200);
    const out: ReactNode[] = [];
    for (let i = a; i < b; i++) out.push(<Row key={i} it={row(l.leaf, i)} g={l.leaf} y={l.y + i * HEIGHT.row} off={off} events={events} />);
    return <>{out}</>;
  }
  const map = plainMap(l.m.game, l.m.map) ?? t('library.group.noMap');
  const groups = l.kind === 'map' ? l.m.modes.flatMap((x) => x.groups) : l.kind === 'mode' ? l.mode.groups : [l.leaf];
  const part: Pick<MapGroups, 'count'> = l.kind === 'map' ? l.m : l.kind === 'mode' ? l.mode : l.leaf;
  const name = l.kind === 'map' ? map : l.kind === 'mode' ? [map, l.mode.mode ?? t('library.group.noMode'), ...(l.leaf?.type ? [l.leaf.type] : [])].join(' › ') : (l.leaf.type ?? t('library.group.noType'));
  const under = l.kind === 'map' ? t('library.table.modes', { count: l.m.modes.length }) : l.kind === 'mode' && l.mode.groups.length > 1 ? t('library.table.types', { count: l.mode.groups.length }) : '';
  const pick = groupFilter(filter, l.kind === 'map' ? { game: l.m.game, map: l.m.map } : l.kind === 'mode' && !l.leaf ? { game: l.m.game, map: l.m.map, mode: l.mode.mode } : (l.leaf as Group));
  return (
    <div className={`lib-line ${l.kind}${off ? ' off' : ''}`} style={place(l.y, l.h)} data-testid={`lib-line-${l.kind}`} data-map={l.m.map ?? ''}>
      <button type="button" className="ghost icon-btn lib-fold" aria-expanded={l.open} aria-label={t(l.open ? 'library.table.fold' : 'library.table.unfold', { name })} data-usage="lib:fold" onClick={() => fold(l.key, !l.open)}>
        <Icon name="chevron" size={13} />
      </button>
      <Tick state={tickOf(picked, groups)} off={off} label={t('library.table.tick', { name })} onTick={(on) => void tickGroups(groups, on)} />
      <button type="button" className="lib-line-name" onClick={() => fold(l.key, !l.open)} title={l.kind === 'map' ? gameName(l.m.game) : name}>
        {name}
      </button>
      <span className="lib-hint">{[...(l.kind === 'map' ? [gameName(l.m.game)] : []), t('library.group.matches', { count: part.count }), under].filter(Boolean).join(' · ')}</span>
      <button type="button" className="lib-link" onClick={() => void openTogether(pick)} data-usage={l.kind === 'map' ? 'cmd:lib.openMap' : 'cmd:lib.openGroup'}>
        {t('library.group.openAll', { count: part.count })}
      </button>
    </div>
  );
}

function Row({ it, g, y, off, events }: { it: Item | undefined; g: Group; y: number; off: boolean; events: boolean }) {
  const on = useLibrary((s) => !!it && s.selected.has(it.id));
  const focused = useLibrary((s) => !!it && s.focus === it.id);
  if (!it) return <div className="lib-trow wait" style={place(y, HEIGHT.row)} />;
  const name = matchName(it);
  const tick = (add: boolean) => {
    const selected = new Set(useLibrary.getState().selected);
    if (add) selected.add(it.id);
    else selected.delete(it.id);
    know([it.id], g);
    useLibrary.setState({ selected, focus: it.id });
  };
  return (
    <div
      className={`lib-trow${on ? ' sel' : ''}${focused ? ' focus' : ''}${off ? ' off' : ''}`}
      style={place(y, HEIGHT.row)}
      title={it.name}
      data-id={it.id}
      onClick={() => useLibrary.setState({ focus: it.id })}
      onDoubleClick={() => void openItems([it.id])}
    >
      <Tick state={on ? 'all' : 'none'} off={off} label={t('library.table.tick', { name })} onTick={tick} />
      <span className="c-match">{name}</span>
      {events && (
        <span className="c-event" title={it.event ?? ''}>
          {eventShort(it)}
        </span>
      )}
      <span className="c-when">{date(it.started)}</span>
      <span className="c-result">{it.outcome}</span>
      <span className="c-length">{length(it.duration)}</span>
      <span className="c-moments">{it.rows ? int(it.rows) : ''}</span>
    </div>
  );
}
