/**
 * The filters in the bar over the view: the teams, a button that adds one, and
 * a chip for each in force. A chip's click changes it, its x takes it away and
 * keeps it in the list "Used before". What does not fit stands behind "+n",
 * which opens the Filter page. Everything here is the store's own filters.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { create } from 'zustand';
import { int, t, useLang } from '../../i18n';
import { isNeutralTeam, rgbToCss, teamBaseColor } from '../../render/colors';
import { isCanonical } from '../../data/canonical';
import { useColumnStore } from '../../data/columnStore';
import { inFrames } from '../../data/slices';
import { wonLostFilter, wonLostKept, wonLostOffered } from '../../data/wonLost';
import { groupedBy, groupSteps, type By } from '../../data/teamGroups';
import { mayHaveRounds, roundPlanSteps } from '../../match/roundInfo';
import { useSessionStore } from '../../session/store';
import { rowsOf } from '../../state/lineage';
import { useAbilityHeat } from '../../state/abilityHeatStore';
import { useStore } from '../../state/store';
import { withData } from '../../data/packed';
import type { AttributeColumn, Dataset, FilterSpec } from '../../state/types';
import { columnLabel, FilterRow, filtersLocked, roundPicks } from '../panels/FilterPanel';
import { useAutoLevel } from '../panels/autoLevel';
import { teamName } from '../replay/replayView';
import { AbilityHeat } from '../replay/AbilityHeat';
import { unitsSteps, type UnitIndex } from '../replay/units';
import { Icon } from '../shell/Icon';
import { CloseX } from '../shell/wayBack';
import { useSoon } from '../useSoon';
import { chipsOf, chipWords, offered, rememberFilter, usedHere, useUsedFilters, withFilter, without, type UnitsLeft } from './filterChips';
import { abilityGame } from './mapRow';
import { stanceFilters, stanceKept, withStance } from '../../figures/stanceFilter';
import { partHitFilters, partHitKept, withPartHit } from '../../person/partHitFilter';
import { openPage } from './pages';
import { usePopover, useUnder } from './TimeParts';

/** More teams than this (a free-for-all's players, the squads of a server) are on the Filter page. */
const TEAMS_SHOWN = 4;
/** A longer team name ends in "…"; the tip has it whole. */
export const TEAM_CHARS = 14;
export const shortTeam = (name: string) => (name.length > TEAM_CHARS ? `${name.slice(0, TEAM_CHARS - 1).trimEnd()}…` : name);

const NO_ROWS = new Float32Array(0);

/** The attribute "Ability" (Rainbow Six: "Gadget"): no column of the rows, the casts' own heat (AbilityHeat.tsx). */
export const ABILITY_COLUMN = '\u0001ability';

/** What is open: the menu, or the editor of one column; from outside too (Display › Abilities, "Heat map of abilities"). */
export const useFilterOpen = create<{ open: { column: string | null } | null }>(() => ({ open: null }));

/** Opens the Ability filter, with the Match shown as heat: the casts are a heat map. */
export function openAbilityFilter(): void {
  const s = useStore.getState();
  if (s.mode === 'team') s.setMode('heat-simple');
  useFilterOpen.setState({ open: { column: ABILITY_COLUMN } });
}

/** Rainbow Six's word where it differs. */
const abilityText = (d: Dataset | null, key: string) => t(abilityGame(d) === 'siege' ? `${key}Siege` : key);

/** The game the data is of, for its list of filters. */
const gameNow = () => useAutoLevel.getState().wanted?.game ?? '';

/** Outside the bar: one made in it kept the first match it was drawn with (`useShut`). */
const close = () => useFilterOpen.setState({ open: null });

export function Filters({ d }: { d: Dataset }) {
  useLang();
  const filters = useStore((s) => s.filters);
  // A column read later changes the data's list in place.
  useColumnStore((c) => c.version);
  const locked = useSessionStore(filtersLocked);
  const persons = filters.find((f) => f.kind === 'persons');
  const index = useSoon(unitsSteps, persons ? rowsOf(d) : null);
  const units = useMemo(() => (persons?.kind === 'persons' && index ? unitsLeft(index, persons.allowed) : undefined), [index, persons]);
  const chips = chipsOf(d, filters);
  const open = useFilterOpen((s) => s.open);
  const setOpen = (next: { column: string | null } | null) => useFilterOpen.setState({ open: next });
  // The heat of abilities stands in for the loaded rows while it is shown: a chip of its own, its x goes back.
  const standing = useAbilityHeat((s) => s.standing);
  const cast = useAbilityHeat((s) => s.place === 'cast');
  const loaded = standing?.loaded ?? d;
  const box = usePopover('filters', !!open, close);
  const { row, hidden } = useOverflow(chips.length + (units ? 0.5 : 0));

  const remove = (f: FilterSpec) => {
    rememberFilter(gameNow(), d, f);
    const s = useStore.getState();
    s.setFilters(without(s.filters, f));
    close();
  };
  return (
    <div className="dock-filters" ref={box} data-testid="dock-filters">
      <TeamsOrSides d={d} />
      <Teams d={d} />
      <button type="button" className="ghost add" disabled={locked} aria-haspopup="menu" aria-expanded={open?.column === null} title={t(locked ? 'heat.filterPanel.viewerLocked' : 'docks.filter.addTitle')} data-usage="panel:addFilter" data-testid="filter-add" onClick={() => setOpen(open?.column === null ? null : { column: null })}>
        <Icon name="plus" size={13} /> <span>{t('docks.filter.add')}</span>
      </button>
      <span className="chips" ref={row}>
        {chips.map((f) => {
          const words = chipWords(d, f, units);
          const column = f.kind === 'range' || f.kind === 'categories' ? f.column : null;
          return (
            <span key={column ?? f.kind} className="chip" data-testid="filter-chip">
              <button type="button" className="ghost" disabled={locked} title={`${words}\n${t('docks.filter.change')}`} data-usage="filter:edit" onClick={() => (column ? setOpen({ column }) : openPage(f.kind === 'persons' ? 'list' : 'filter'))}>
                {words}
              </button>
              <button type="button" className="ghost icon-btn" disabled={locked} aria-label={t('docks.filter.off', { filter: words })} title={t('docks.filter.off', { filter: words })} data-usage="filter:off" data-testid="filter-off" onClick={() => remove(f)}>
                <Icon name="close" size={11} />
              </button>
            </span>
          );
        })}
        {standing && (
          <span className="chip" data-testid="filter-chip-ability">
            <button type="button" className="ghost" disabled={locked} title={t('docks.filter.change')} data-usage="filter:edit" onClick={() => setOpen({ column: ABILITY_COLUMN })}>
              {abilityText(loaded, cast ? 'docks.abilities.chipUsed' : 'docks.abilities.chipLanded')}
            </button>
            <button type="button" className="ghost icon-btn" disabled={locked} aria-label={t('docks.filter.off', { filter: abilityText(loaded, 'docks.abilities.filter') })} title={t('docks.filter.off', { filter: abilityText(loaded, 'docks.abilities.filter') })} data-usage="filter:off" data-testid="filter-off-ability" onClick={() => useAbilityHeat.getState().back()}>
              <Icon name="close" size={11} />
            </button>
          </span>
        )}
      </span>
      {hidden > 0 && (
        <button type="button" className="ghost more" title={t('docks.filter.restTitle')} data-usage="page:filter" data-testid="filter-rest" onClick={() => openPage('filter')}>
          +{int(hidden)}
        </button>
      )}
      {open && <Menu d={d} game={abilityGame(loaded)} column={open.column} filters={filters} onColumn={(column) => setOpen({ column })} onClose={close} />}
    </div>
  );
}

/** Stance, one click each: standing, crouched, lying or in the air, as the recording says them; one at a time, a second click takes it off. */
export function StanceRow({ d, filters }: { d: Dataset; filters: FilterSpec[] }) {
  const offered = stanceFilters(d);
  if (!offered.length) return null;
  const kept = filters.map((f) => stanceKept(f, d)).find((k) => k !== null) ?? null;
  const name = t('replay.field.stance');
  return (
    <div className="result" role="group" aria-label={name} data-testid="filter-stance">
      <span>{name}</span>
      {offered.map(({ choice }) => (
        <button
          key={choice}
          type="button"
          role="menuitemcheckbox"
          aria-checked={kept === choice}
          className={kept === choice ? 'on' : undefined}
          aria-label={`${name}: ${t(`docks.stance.${choice}`)}`}
          data-usage="filter:stance"
          data-testid={`filter-stance-${choice}`}
          onClick={() => {
            const s = useStore.getState();
            s.setFilters(withStance(s.filters, d, choice));
          }}
        >
          {t(`docks.stance.${choice}`)}
        </button>
      ))}
    </div>
  );
}

/** Part hit, one click each: head, chest, arms or legs, as the recording's hit groups name them; a second click takes it off. */
export function PartHitRow({ d, filters }: { d: Dataset; filters: FilterSpec[] }) {
  const offered = partHitFilters(d);
  if (!offered.length) return null;
  const kept = filters.map((f) => partHitKept(f, d)).find((k) => k !== null) ?? null;
  const name = t('docks.partHit.title');
  return (
    <div className="result" role="group" aria-label={name} data-testid="filter-part-hit">
      <span>{name}</span>
      {offered.map(({ part }) => (
        <button
          key={part}
          type="button"
          role="menuitemcheckbox"
          aria-checked={kept === part}
          className={kept === part ? 'on' : undefined}
          aria-label={`${name}: ${t(`docks.partHit.${part}`)}`}
          data-usage="filter:partHit"
          data-testid={`filter-part-${part}`}
          onClick={() => {
            const s = useStore.getState();
            s.setFilters(withPartHit(s.filters, d, part));
          }}
        >
          {t(`docks.partHit.${part}`)}
        </button>
      ))}
    </div>
  );
}

/** Who won, one click each: the rows of those who won, or lost; a second click takes it off again. The menu stays, to add a side to it. */
export function Result({ d, column, filters }: { d: Dataset; column: string; filters: FilterSpec[] }) {
  const now = filters.find((f) => f.kind === 'range' && f.column === column);
  const kept = now && wonLostKept(now, d);
  const name = columnLabel(column);
  return (
    <div className="result" role="group" aria-label={name} data-testid="filter-result">
      <span>{name}</span>
      {(['won', 'lost'] as const).map((k) => (
        <button
          key={k}
          type="button"
          role="menuitemcheckbox"
          aria-checked={kept === k}
          className={kept === k ? 'on' : undefined}
          aria-label={`${name}: ${t(`heat.filterPanel.outcome.${k}`)}`}
          data-usage="filter:result"
          data-testid={`filter-${k}`}
          onClick={() => {
            const s = useStore.getState();
            const f = wonLostFilter(column, k === 'won');
            s.setFilters(kept === k ? without(s.filters, f) : withFilter(s.filters, f));
          }}
        >
          {t(`heat.filterPanel.outcome.${k}`)}
        </button>
      ))}
    </div>
  );
}

/** Which units are left in, by name. */
function unitsLeft(index: UnitIndex, allowed: readonly number[]): UnitsLeft {
  const on = new Set(allowed);
  const out: UnitsLeft = { shown: [], hidden: [] };
  for (const u of index.units) if (u.kind !== 'weapon') (u.persons.some((p) => on.has(p)) ? out.shown : out.hidden).push(u.name);
  return out;
}

/** The chips stand in one line; those that would start a second are counted. `key`: what they are worked out for. */
function useOverflow(key: number): { row: (el: HTMLSpanElement | null) => void; hidden: number } {
  const [el, row] = useState<HTMLSpanElement | null>(null);
  const [hidden, setHidden] = useState(0);
  const look = useCallback(() => {
    if (!el) return;
    const all = [...el.children] as HTMLElement[];
    const top = all[0]?.offsetTop ?? 0;
    setHidden(all.filter((c) => c.offsetTop > top + 4).length);
  }, [el]);
  useLayoutEffect(look, [look, key]);
  useEffect(() => {
    if (!el) return;
    const o = new ResizeObserver(look);
    o.observe(el);
    return () => o.disconnect();
  }, [el, look]);
  return { row, hidden };
}

/** Which teams were hidden while the rows were put together a way, by its team column: the way back shows it as it was. */
const hiddenThen = new WeakMap<object, Record<number, boolean>>();

/** Puts the rows together by team or by side; the camera, the clock and whoever is followed stay. */
export async function groupBy(by: By): Promise<void> {
  const from = useStore.getState().dataset;
  if (!from?.teamId) return;
  const words: [string, string] = [t('docks.sides.attack'), t('docks.sides.defence')];
  const made = await inFrames(groupSteps(from, by, words), true);
  const { dataset: now, teamVisibility } = useStore.getState();
  // Another load, or put together anew, meanwhile.
  if (!made || !now || now.teamId !== from.teamId) return;
  // The ground fit may have moved the heights: the grouping is worked out, put on the rows as they are now.
  const dataset = now === from ? made : await inFrames(groupSteps(now, by, words), true);
  if (!dataset || useStore.getState().dataset !== now) return;
  hiddenThen.set(from.teamId, teamVisibility);
  useStore.setState({ dataset, teamVisibility: hiddenThen.get(dataset.teamId!) ?? {} });
}

/** In a game of rounds: the two groups are the teams, or attack and defence. */
function TeamsOrSides({ d }: { d: Dataset }) {
  const plan = useSoon(roundPlanSteps, mayHaveRounds(d) ? d : null);
  const by = useMemo(() => groupedBy(d, plan), [d, plan]);
  if (!by) return null;
  const sides = by === 'sides';
  const words = `${t(sides ? 'docks.sides.onSides' : 'docks.sides.onTeams')}\n${t('docks.sides.why')}`;
  return (
    <button type="button" className={`ghost by${sides ? ' on' : ''}`} aria-pressed={sides} aria-label={t(sides ? 'docks.sides.onSides' : 'docks.sides.onTeams')} title={words} data-usage="team:sides" data-testid="teams-or-sides" onClick={() => void groupBy(sides ? 'teams' : 'sides')}>
      <span>{t(sides ? 'docks.sides.sides' : 'docks.sides.teams')}</span> <Icon name="swap" size={14} />
    </button>
  );
}

/** The teams as chips: a click takes one out of the picture or back in. */
function Teams({ d }: { d: Dataset }) {
  const visible = useStore((s) => s.teamVisibility);
  const toggle = useStore((s) => s.toggleTeam);
  // Read so the dots are drawn again in another palette.
  useStore((s) => s.heat.teamPaletteActive);
  const teams = d.teamLabels.map((_, i) => i).filter((i) => !isNeutralTeam(d.teamLabels, i) && (d.teamSizes?.[i] ?? 1) > 0);
  if (!d.teamId || teams.length < 2) return null;
  if (teams.length > TEAMS_SHOWN) {
    const off = teams.filter((i) => visible[i] === false).length;
    return (
      <button type="button" className="ghost team" title={t('docks.filter.teamsTitle')} data-usage="page:filter" onClick={() => openPage('filter')}>
        {off ? t('docks.filter.teamsOf', { on: int(teams.length - off), count: int(teams.length) }) : t('docks.filter.teams', { count: teams.length })}
      </button>
    );
  }
  return (
    <>
      {teams.map((i) => {
        const on = visible[i] !== false;
        const name = teamName(d, i);
        return (
          <button key={i} type="button" className={`ghost team${on ? '' : ' off'}`} aria-pressed={on} title={`${name}\n${t(on ? 'docks.filter.teamHide' : 'docks.filter.teamShow')}`} data-usage="team:toggle" data-testid={`team-${i}`} onClick={() => toggle(i, !on)}>
            <i style={{ background: rgbToCss(teamBaseColor(i)) }} />
            {shortTeam(name)}
          </button>
        );
      })}
    </>
  );
}

/** The card under the bar: the filters used before and the columns to filter by, or one column's values. */
function Menu({ d, game, column, filters, onColumn, onClose }: { d: Dataset; game: 'hero' | 'siege' | null; column: string | null; filters: FilterSpec[]; onColumn: (column: string) => void; onClose: () => void }) {
  const list = useUsedFilters((s) => s.used[gameNow()]);
  const first = useRef<HTMLButtonElement>(null);
  const place = useUnder('filter-add');
  useEffect(() => first.current?.focus({ preventScroll: true }), [column]);
  const set = useStore.getState().setFilters;
  const word = (key: string) => t(game === 'siege' ? `${key}Siege` : key);
  if (column === ABILITY_COLUMN)
    return (
      <div className="dock-pop filter-pop edit" ref={place} role="dialog" aria-label={word('docks.abilities.filter')} data-testid="filter-edit-ability">
        <div className="dock-pop-head">
          {word('docks.abilities.filter')}
          <CloseX way="filter-edit" onClose={onClose} />
        </div>
        <AbilityHeat />
      </div>
    );
  if (column !== null) {
    const a = d.attrs.find((x) => x.name === column);
    if (!a) return null;
    // Its rows in no prop (FilterPanel.tsx, NO_ROWS).
    const attr: AttributeColumn = withData(a, NO_ROWS);
    const spec = filters.find((f) => (f.kind === 'range' || f.kind === 'categories') && f.column === column);
    return (
      <div className="dock-pop filter-pop edit" ref={place} role="dialog" aria-label={columnLabel(column)} data-testid="filter-edit">
        <div className="dock-pop-head">
          {columnLabel(column)}
          <CloseX way="filter-edit" onClose={onClose} />
        </div>
        <FilterRow
          attr={attr}
          spec={spec}
          onChange={(next) => {
            const now = useStore.getState().filters;
            set(next ? withFilter(now, next) : now.filter((f) => !((f.kind === 'range' || f.kind === 'categories') && f.column === column)));
          }}
        />
      </div>
    );
  }
  const results = wonLostOffered(d);
  // Won and Lost have their own row.
  const used = usedHere(d, list, filters).filter((f) => !(f.kind === 'range' && results.includes(f.column) && wonLostKept(f, d)) && !stanceKept(f, d) && !partHitKept(f, d));
  const columns = offered(d).filter((name) => !results.includes(name));
  return (
    <div className="dock-pop filter-pop" ref={place} role="menu" aria-label={t('docks.filter.add')} data-testid="filter-menu">
      {results.map((name) => (
        <Result key={name} d={d} column={name} filters={filters} />
      ))}
      <StanceRow d={d} filters={filters} />
      <PartHitRow d={d} filters={filters} />
      {used.length > 0 && (
        <div role="group" aria-label={t('docks.filter.used')} data-testid="filter-used">
          <h4>{t('docks.filter.used')}</h4>
          {used.map((f, i) => (
            <button
              key={JSON.stringify(f)}
              ref={i ? undefined : first}
              type="button"
              role="menuitem"
              data-usage="filter:again"
              onClick={() => {
                set(withFilter(useStore.getState().filters, f));
                onClose();
              }}
            >
              <span>{chipWords(d, f)}</span>
              <small>{t('docks.filter.on')}</small>
            </button>
          ))}
        </div>
      )}
      <div role="group" aria-label={t('docks.filter.by')}>
        <h4>{t('docks.filter.by')}</h4>
        {game && (
          <button type="button" role="menuitem" data-usage="filter:ability" data-testid="filter-ability" onClick={() => openAbilityFilter()}>
            <span>{word('docks.abilities.filter')}</span>
            <small>{word('docks.abilities.filterSay')}</small>
            <Icon name="right" size={11} />
          </button>
        )}
        {columns.map((name, i) => (
          <button key={name} ref={i || used.length ? undefined : first} type="button" role="menuitem" data-usage="filter:column" onClick={() => onColumn(name)}>
            <ColumnName name={name} />
            <small>{t(onlyFromTo(d, name) ? 'docks.filter.range' : 'docks.filter.several')}</small>
            <Icon name="right" size={11} />
          </button>
        ))}
      </div>
      <button
        type="button"
        role="menuitem"
        className="other"
        data-usage="page:filter"
        onClick={() => {
          openPage('filter');
          onClose();
        }}
      >
        {t('docks.filter.other')}
      </button>
    </div>
  );
}

/** A number column that offers nothing but a from-to: the rounds also have a button each (`roundPicks`). */
function onlyFromTo(d: Dataset, name: string): boolean {
  const a = d.attrs.find((x) => x.name === name);
  return a?.kind === 'number' && !roundPicks(a);
}

/** A column in the viewer's words; where those are not the file's, the file's name small under them, as the Filter page lists it. */
export function ColumnName({ name }: { name: string }) {
  const label = columnLabel(name);
  return (
    <span className="col-name" title={name}>
      {label}
      {label !== name && !isCanonical(name) && <small className="raw">{name}</small>}
    </span>
  );
}
