import { hiddenAt, hiddenSpans } from '../../data/acmiFlags';
import { memo, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useEngine } from '../EngineContext';
import { useStore } from '../../state/store';
import { useReplayStore } from '../../state/replayStore';
import type { Dataset, FilterSpec } from '../../state/types';
import { rgbToCss, teamBaseColor } from '../../render/colors';
import { int, t, useLang } from '../../i18n';
import { Check, Section } from '../controls';
import { SortControl } from '../sort/SortControl';
import { useSort } from '../sort/useSort';
import { usePlayhead, useRowsDataset } from './hooks';
import { sortedUnits, unitSorts, UNIT_SORT } from './unitOrder';
import { personAt, unitsInPlaySteps, vehicleNow, type Unit, type UnitKind, unitsSteps } from './units';
import { useSoonWith, useSoon } from '../useSoon';
import { rowsOf } from '../../state/lineage';
import { useStagedCount } from '../Staged';
import { teamName } from './replayView';
import { selectAndFollow } from './ReplayOverlay';
import { clearLook, lookAtUnit } from './pair';
import { useShell } from '../shell/shellStore';
import { NoteBadge } from '../notes/NoteBadge';
import { postureColumns, postureSign, type PostureSign } from '../../figures/personMotion';
import { rowAtTime } from './kindFields';
import { matchOfSession } from '../../data/matchRows';
import { UnitModelsNote } from '../panels/UnitModels';
import { meGame, meIn, useMe } from '../../state/meStore';

/** So many teams are listed apart; more (a free-for-all) are one list. */
const TEAMS_APART = 6;

/** Rows a section lists before asking for a search. */
const MAX_ROWS = 400;

/** Show or hide units' tracks: through the person filter, so the Filters panel says so too. */
export function setUnitsShown(d: Dataset, persons: number[], shown: boolean): void {
  const s = useStore.getState();
  const f = s.filters.find((x) => x.kind === 'persons');
  const all = d.personLabels.length;
  const allowed = new Set<number>(f && f.kind === 'persons' ? f.allowed : Array.from({ length: all }, (_, i) => i));
  for (const p of persons) {
    if (shown) allowed.add(p);
    else allowed.delete(p);
  }
  const rest = s.filters.filter((x) => x.kind !== 'persons');
  s.setFilters(allowed.size >= all ? rest : [...rest, { kind: 'persons', allowed: [...allowed].sort((a, b) => a - b) } as FilterSpec]);
}

/** Whether these tracks are the only ones shown. */
export function onlyShown(filters: readonly FilterSpec[], persons: readonly number[]): boolean {
  const f = filters.find((x) => x.kind === 'persons');
  if (!f || f.kind !== 'persons' || f.allowed.length !== persons.length) return false;
  // A set for a side of thousands: each looked for in the list was their square.
  const on = new Set(f.allowed);
  return persons.every((p) => on.has(p));
}

/** Only these: figures, trails and heat of nobody else. Once more: everybody again. */
export function setOnly(persons: readonly number[]): void {
  const s = useStore.getState();
  const rest = s.filters.filter((x) => x.kind !== 'persons');
  if (onlyShown(s.filters, persons)) return s.setFilters(rest);
  // The camera does not stay on somebody who is no longer there.
  const r = useReplayStore.getState();
  if (r.follow !== null && !persons.includes(r.follow)) r.stopFollow();
  s.setFilters([...rest, { kind: 'persons', allowed: [...persons].sort((a, b) => a - b) }]);
}

/**
 * Every unit of the replay, players and AI apart, each by name: a click
 * follows it and shows its data, the eye shows or hides it. Searchable;
 * dimmed while it is not in the match at the playhead.
 */
export function UnitList() {
  // The same across the ground fit's new heights (`useRowsDataset`): nothing here reads a height.
  const dataset = useRowsDataset();
  const filters = useStore((s) => s.filters);
  const session = useStore((s) => s.team.session);
  const follow = useReplayStore((s) => s.followUnit);
  const selected = useReplayStore((s) => s.selected);
  const me = useMe((s) => meIn(s, meGame(dataset)));
  const target = useReplayStore((s) => s.target);
  const now = usePlayhead();
  const docks = useShell((s) => s.layout === 'docks');
  const postures = useMemo(() => (dataset ? postureColumns(dataset) : null), [dataset]);
  const [query, setQuery] = useState('');
  // Decoys, shells and debris: hundreds in an air combat recording, out of the lists unless asked for.
  const [decoys, setDecoys] = useState(false);
  const index = useSoon(unitsSteps, dataset ? rowsOf(dataset) : null) ?? null;
  const allowed = useMemo(() => {
    const f = filters.find((x) => x.kind === 'persons');
    return f && f.kind === 'persons' ? new Set(f.allowed) : null;
  }, [filters]);
  // Only the units of the matches being played.
  // Worked out between frames (`useSoonWith`): the list shows once it is (undefined till then; null: every unit).
  const inPlay = useSoonWith(() => {
    if (!dataset) return null;
    const f = filters.find((x) => x.kind === 'categories' && /^(match(_?id)?|source file)$/i.test(x.column.trim()));
    return unitsInPlaySteps(dataset, session, f && f.kind === 'categories' ? { column: f.column, allowed: f.allowed } : null);
  }, [dataset, session, filters]);
  const sort = useSort<Unit>(UNIT_SORT, unitSorts(dataset), 'name');
  const language = useLang();
  const groups = useMemo(() => {
    if (!index || inPlay === undefined) return null;
    const q = query.trim().toLowerCase();
    const match = (u: Unit) =>
      (!inPlay || inPlay.has(u.key)) &&
      (!q || u.name.toLowerCase().includes(q) || u.vehicles.some((v) => v.toLowerCase().includes(q)) || !!u.vehicleClass?.toLowerCase().includes(q) || u.nation?.toLowerCase() === q);
    const by = (k: UnitKind) => sortedUnits(index.units.filter((u) => u.kind === k && match(u) && (decoys || !u.decoy)), sort.option, sort.dir, language);
    return { player: by('player'), ai: by('ai'), weapon: by('weapon'), decoys: index.units.reduce((n, u) => n + (u.decoy && match(u) ? 1 : 0), 0) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, query, inPlay, decoys, sort.by, sort.dir, language]);
  if (!dataset || !index || !groups || index.units.length === 0) return null;
  const visible = (u: Unit) => !allowed || u.persons.some((p) => allowed.has(p));
  const live = (u: Unit) => liveAt(u, now);

  // A side's colour and name, once a drawing and not once a row.
  const sides = new Map<number, [string, string]>();
  const sideOf = (team: number): [string, string] => {
    let s = sides.get(team);
    if (!s) sides.set(team, (s = team >= 0 ? [rgbToCss(teamBaseColor(team)), teamName(dataset, team)] : ['#9aa3ad', '—']));
    return s;
  };
  const row = (u: Unit) => {
    const [colour, side] = sideOf(u.team);
    const there = live(u);
    // The vehicle the player is in at the playhead: a respawn in another vehicle shows the new one.
    const v = vehicleNow(dataset, u, personAt(u, now), now);
    return (
      <UnitRow
        key={u.key}
        u={u}
        dataset={dataset}
        colour={colour}
        side={side}
        live={there}
        shown={visible(u)}
        followed={follow === u.key}
        following={!!follow}
        selected={selected === u.key}
        target={target === u.key}
        me={me === u.name}
        vehicle={v && !u.name.startsWith(v) ? v : ''}
        sign={docks && postures && there ? postureSign(postures, rowAtTime(dataset, personAt(u, now), now, matchOfSession(dataset, session))) : null}
        only={docks ? onlyShown(filters, u.persons) : null}
        language={language}
      />
    );
  };

  const teams = docks ? [...new Set(groups.player.map((u) => u.team))].sort((a, b) => a - b) : [];
  // Hidden by the recording now (ACMI Visible 0): out of the list while it is, as it is out of the view.
  const unhidden = (u: Unit) => !hiddenSpans(dataset) || !u.persons.every((p) => hiddenAt(dataset, p, now));
  const block = (kind: UnitKind, all: Unit[], open: boolean, team?: number) => {
    const list = hiddenSpans(dataset) ? all.filter(unhidden) : all;
    if (!list.length) return null;
    const persons = list.flatMap((u) => u.persons);
    const anyShown = list.some(visible);
    return (
      <UnitGroup key={team === undefined ? kind : `team${team}`} open={open} list={list} row={row}>
          <span>
            {team === undefined ? t(`replay.units.${kind}`) : teamName(dataset, team)} <span className="count">{int(list.length)}</span>
          </span>
          {team !== undefined && <OnlyButton persons={persons} on={onlyShown(filters, persons)} />}
          <button
            className="small link"
            onClick={(e) => {
              e.preventDefault();
              setUnitsShown(dataset, persons, !anyShown);
            }}
          >
            {anyShown ? t('replay.units.hideAll') : t('replay.units.showAll')}
          </button>
      </UnitGroup>
    );
  };

  return (
    <Section title={t('replay.units.title')} defaultOpen right={<span className="count">{int(inPlay ? inPlay.size : index.units.length)}</span>}>
      <input className="unit-search" type="search" placeholder={t('replay.units.search')} value={query} onChange={(e) => setQuery(e.target.value)} />
      <UnitModelsNote />
      {index.units.length > 1 && <SortControl sort={sort} />}
      {/* In the docks under their team's name, which can be looked at alone. */}
      {docks && teams.length > 1 && teams.length <= TEAMS_APART ? teams.map((x) => block('player', groups.player.filter((u) => u.team === x), true, x)) : block('player', groups.player, true)}
      {block('ai', groups.ai, groups.player.length === 0 || !!query)}
      {block('weapon', groups.weapon, !!query)}
      {groups.decoys > 0 && (
        <Check label={t('far.decoys', { count: groups.decoys })} checked={decoys} onChange={setDecoys} title={t('far.decoysTitle')} />
      )}
      {index.aiFrom === 'none' && <div className="hint">{t('replay.units.noAi')}</div>}
      {index.aiFrom === 'pilot' && <div className="hint">{t('replay.units.aiByPilot')}</div>}
      {index.aiFrom === 'userId' && <div className="hint">{t('replay.units.aiByUser')}</div>}
    </Section>
  );
}

/**
 * One unit's row, drawn again only when something in it changes: the list asks twice a second while it plays, and
 * hundreds of rows built anew each time were most of what the panel left for the garbage collector.
 */
export const UnitRow = memo(function UnitRow({ u, dataset, colour, side, live, shown, followed, following, selected, target, me, vehicle, sign, only }: {
  u: Unit;
  dataset: Dataset;
  colour: string;
  side: string;
  live: boolean;
  shown: boolean;
  followed: boolean;
  /** Some unit is followed. */
  following: boolean;
  selected: boolean;
  target: boolean;
  me: boolean;
  /** What it is in now, where its name does not say so; '' none. */
  vehicle: string;
  sign: PostureSign | null;
  /** It alone is shown; null: no button for it. */
  only: boolean | null;
  /** The words are in it, so a change of language draws the row again. */
  language: string;
}) {
  const engine = useEngine();
  const listed = [u.vehicleClass, u.nation].filter(Boolean).join(' · ');
  return (
    <div
      className={`unit-row${live ? '' : ' gone'}${followed ? ' followed' : ''}${selected ? ' selected' : ''}${target ? ' target' : ''}${shown ? '' : ' hidden'}`}
      onClick={(e) => {
        const now = engine?.live.playhead ?? 0;
        // Ctrl or Alt: look at it from the followed unit instead.
        if ((e.ctrlKey || e.altKey) && following && !followed) {
          if (target) clearLook();
          else lookAtUnit(u, personAt(u, now));
          return;
        }
        if (followed) {
          useReplayStore.getState().stopFollow();
          return;
        }
        // Not in the match now: to when it next is, else only its card.
        const here = liveAt(u, now);
        const next = here ? null : u.spans.map((s) => s[0]).filter((a) => a > now).sort((a, b) => a - b)[0];
        if (next !== undefined && next !== null) useStore.getState().seek(next + 0.05);
        if (here || next !== undefined) selectAndFollow(u, personAt(u, next ?? now));
        else useReplayStore.getState().select(u.key);
      }}
      title={t('replay.units.rowTitle', { name: u.name, team: side })}
    >
      <span className="swatch" style={{ background: colour }} />
      <span className="who">{u.name}</span>
      {me && <span className="unit-me">{t('replay.me.you')}</span>}
      <NoteBadge anchor={`unit:${u.key}`} />
      <StanceSign sign={sign} />
      {vehicle && (
        <span className="veh" title={listed ? `${vehicle} · ${listed}` : undefined}>
          {vehicle}
        </span>
      )}
      {following && !followed && (
        <button
          className={`look${target ? ' on' : ''}`}
          title={target ? t('replay.lookAt.clearTitle') : t('replay.lookAt.rowTitle')}
          onClick={(e) => {
            e.stopPropagation();
            if (target) clearLook();
            else lookAtUnit(u, personAt(u, engine?.live.playhead ?? 0));
          }}
        >
          ⌖
        </button>
      )}
      {only !== null && <OnlyButton persons={u.persons} on={only} />}
      <button
        className={`eye${shown ? '' : ' off'}`}
        title={shown ? t('replay.units.hide') : t('replay.units.show')}
        onClick={(e) => {
          e.stopPropagation();
          setUnitsShown(dataset, u.persons, !shown);
        }}
      >
        {shown ? '◉' : '○'}
      </button>
    </div>
  );
});

const liveAt = (u: Unit, now: number) => u.spans.some(([a, b]) => a <= now && now <= b);

/** "only": this player or team alone, everywhere; lit while it is. */
function OnlyButton({ persons, on }: { persons: number[]; on: boolean }) {
  return (
    <button
      type="button"
      className={`only${on ? ' on' : ''}`}
      aria-pressed={on}
      title={t(on ? 'docks.list.everybody' : 'docks.list.onlyTitle')}
      data-usage="units:only"
      data-testid="unit-only"
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setOnly(persons);
      }}
    >
      {t('docks.list.only')}
    </button>
  );
}

/**
 * A group of the unit list: its rows only while it is open (a closed group's hundreds of AI units and weapons
 * were built all the same as the Match tab opened), put on screen a few dozen a frame (`useStagedCount`).
 */
function UnitGroup({ open, list, row, children }: { open: boolean; list: Unit[]; row: (u: Unit) => ReactNode; children: ReactNode }) {
  const [isOpen, setOpen] = useState(open);
  // Opened or closed by the list (a search), as the attribute says.
  useEffect(() => setOpen(open), [open]);
  const n = useStagedCount(isOpen ? Math.min(list.length, MAX_ROWS) : 0);
  return (
    <details className="unit-group" open={open} onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary>{children}</summary>
      {isOpen && list.slice(0, n).map(row)}
      {isOpen && list.length > MAX_ROWS && n >= MAX_ROWS && <div className="hint">{t('replay.units.more', { count: list.length - MAX_ROWS })}</div>}
    </details>
  );
}

/** A small sign when a player is crouched, lying or in the air; standing shows none, so the list stays calm. */
const SIGN: Record<PostureSign, string> = { crouch: '▾', prone: '▁', air: '↑' };

export function StanceSign({ sign }: { sign: PostureSign | null }) {
  if (!sign) return null;
  return (
    <span className={`stance-sign ${sign}`} title={t(`docks.stance.${sign}`)} aria-label={t(`docks.stance.${sign}`)} data-testid="stance-sign">
      {SIGN[sign]}
    </span>
  );
}
