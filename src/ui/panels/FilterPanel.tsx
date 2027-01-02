import { AbilityHeat } from '../replay/AbilityHeat';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../../state/store';
import { CANON, isCanonical } from '../../data/canonical';
import { END_REASON, outcomeKind, ROUND_NUMBER } from '../../data/outcome';
import { valueLabel } from '../../data/valueWords';
import { filterIds } from '../../render/filterTables';
export { valueLabel };
import { activeFilterFlags } from '../../render/filterTables';
import { retryColumn, useColumnStore, type ColumnEntry } from '../../data/columnStore';
import { tallyKnown, tallySteps, withData } from '../../data/packed';
import type { AttributeColumn, Dataset, FilterSpec } from '../../state/types';
import { Section, Segmented } from '../controls';
import { int, num, t } from '../../i18n';
import { NumberBox } from '../NumberBox';
import { LongList } from '../LongList';
import { SortControl } from '../sort/SortControl';
import { useSort, useSorted } from '../sort/useSort';
import { useSessionStore } from '../../session/store';
import { session } from '../../session/client';
import { openSection, sectionId } from '../shell/sections';

/**
 * A viewer in a session who keeps the filters in sync sees the session's filters, read-only: a viewer changes
 * nobody's view. One click makes them its own (then they are its alone, and free).
 */
export function filtersLocked(s: { state: string; role: string | null; sync: { on: boolean; own: string[] } }): boolean {
  return s.state === 'joined' && s.role === 'viewer' && s.sync.on && !s.sync.own.includes('filters');
}

/**
 * Live filters over the retained columns.
 *
 * Filtering happens on the GPU, so dragging a range or toggling a category
 * re-filters the whole dataset on the next frame — no re-parse, no rebuilt
 * subset. Any number of filters apply at once, ANDed across columns; within a
 * column the ticked values are ORed (see render/filterTables.ts).
 */
/**
 * A column as a panel's props see it, without its rows. In a development build React
 * walks a changed prop key by key for its performance tracks; a typed array of 86M rows
 * made that 86M string keys, a minute's hang and an out-of-memory crash of the tab.
 */
const NO_ROWS = new Float32Array(0);

export function FilterPanel() {
  const dataset = useStore((s) => s.dataset);
  const filters = useStore((s) => s.filters);
  const setFilters = useStore((s) => s.setFilters);
  // A column arriving or evicted changes `dataset.attrs` in place: this redraws the list.
  useColumnStore((c) => c.version);
  const entries = useColumnStore((c) => c.entries);
  const later = Object.values(entries).filter((e) => e.state !== 'resident');
  const locked = useSessionStore(filtersLocked);
  // Filters coming into force (the session's or one's own) open the section, so they are seen
  // (user test 2026-12-12: a member saw no filters while the host's were on).
  const inForce = !!dataset && activeFilterFlags(dataset, filters).some(Boolean);
  const hadForce = useRef(inForce);
  useEffect(() => {
    if (inForce && !hadForce.current) openSection(sectionId(t('heat.filterPanel.title')));
    hadForce.current = inForce;
  }, [inForce]);

  if (!dataset) return null;

  // As the renderers decide it, so what this counts is what is applied: every
  // filter that restricts anything, however many. One that lets everything
  // through - all values ticked, a range over the whole column - is not counted.
  const activeCount = activeFilterFlags(dataset, filters).filter(Boolean).length;
  const columnCount = filters.filter((f) => f.kind === 'range' || f.kind === 'categories' || f.kind === 'teams').length;

  const filterFor = (name: string): FilterSpec | undefined =>
    filters.find((f) => (f.kind === 'range' || f.kind === 'categories') && f.column === name);

  const replace = (name: string, next: FilterSpec | null) => {
    const rest = filters.filter(
      (f) => !((f.kind === 'range' || f.kind === 'categories') && f.column === name),
    );
    setFilters(next ? [...rest, next] : rest);
  };

  const teamRow = teamFilterColumn(dataset);
  if (dataset.attrs.length === 0 && later.length === 0 && !teamRow) {
    return (
      <Section title={t('heat.filterPanel.title')}>
        <div className="hint">
          {t('heat.filterPanel.noColumns', { label: t('heat.sourcePanel.keepForFiltering') })}
        </div>
      </Section>
    );
  }

  return (
    <Section
      title={t('heat.filterPanel.title')}
      // Filters in force are shown, not hidden in a closed section (user test 2026-12-12: a member saw none).
      defaultOpen={inForce || locked}
      right={
        <span style={{ color: 'var(--text-faint)' }}>{activeCount > 0 ? int(activeCount) : ''}</span>
      }
    >
      {locked ? (
        <div className="hint filter-locked" role="status">
          {t('heat.filterPanel.viewerLocked')}{' '}
          <button type="button" className="small" onClick={() => session.setSync({ own: [...useSessionStore.getState().sync.own, 'filters'] })}>
            {t('heat.filterPanel.viewerOwn')}
          </button>
        </div>
      ) : (
        <div className="hint">{t('heat.filterPanel.hint')}</div>
      )}
      <fieldset disabled={locked} className="filter-rows" aria-disabled={locked}>
      <AbilityHeat />
      <SiegePresets attrs={dataset.attrs} filters={filters} setFilters={setFilters} />

      {teamRow && <TeamFilterRow column={teamRow} labels={dataset.teamLabels} sizes={dataset.teamSizes} />}

      {listed(dataset.attrs).map((a) => {
        // The rows' own array in no prop and no function: the last tree drawn would keep a column given back (1.2 GB of them on 30 million rows).
        const attr = withData(a, NO_ROWS);
        return <FilterRow key={attr.name} attr={attr} spec={filterFor(attr.name)} onChange={(next) => replace(attr.name, next)} />;
      })}

      {later.length > 0 && <LaterColumns later={later} />}

      {columnCount > 0 && (
        <button onClick={() => setFilters(filters.filter((f) => f.kind === 'persons'))}>
          {t('heat.filterPanel.clearAll')}
        </button>
      )}
      </fieldset>
    </Section>
  );
}

/**
 * The column the data's teams are by, when the filters should offer it: the
 * team column (CS2's CT and T, Siege's attack and defence, a battle's teams)
 * is not one of the filter columns but the data's groups, so it had no row
 * here and a side could not be picked (FB12-M6). Null with fewer than two
 * groups, or where the same column is also a filter column of its own.
 */
export function teamFilterColumn(d: Pick<Dataset, 'teamLabels' | 'teamId' | 'roleColumns' | 'attrs'>): string | null {
  if (!d.teamId || d.teamLabels.length < 2) return null;
  const name = d.roleColumns?.team ?? '';
  if (name && d.attrs.some((a) => a.name === name && a.kind === 'category')) return null;
  return name || 'team';
}

/** What the team row is called: "Side" for a column of sides or spawns, else "Team". */
export function teamRowTitle(column: string): string {
  return /side|spawn|faction|coalition|alliance/i.test(column) ? t('heat.filterPanel.col.side') : t('heat.filterPanel.col.team');
}

/** The data's teams or sides to tick, as the `teams` filter (`render/filterTables.ts`): heat and figures alike. */
function TeamFilterRow({ column, labels, sizes }: { column: string; labels: string[]; sizes: Uint32Array | null }) {
  const filters = useStore((s) => s.filters);
  const setFilters = useStore((s) => s.setFilters);
  const spec = filters.find((f) => f.kind === 'teams');
  const allowed = new Set(spec && spec.kind === 'teams' ? spec.allowed : labels.map((_, i) => i));
  const set = (next: Set<number>) => {
    const rest = filters.filter((f) => f.kind !== 'teams');
    setFilters(next.size === labels.length ? rest : [...rest, { kind: 'teams', allowed: [...next].sort((a, b) => a - b) }]);
  };
  return (
    <div className="field" data-testid="filter-teams">
      <div className="label">
        <span title={column}>{teamRowTitle(column)}</span>
        <span className="val">
          {allowed.size}/{labels.length}
        </span>
      </div>
      <LongList count={labels.length} maxHeight={150} row={(i) => {
        const label = labels[i];
        return (
          <div className="team-row" key={i}>
            <input
              type="checkbox"
              data-team={label}
              checked={allowed.has(i)}
              onChange={(e) => {
                const next = new Set(allowed);
                if (e.target.checked) next.add(i);
                else next.delete(i);
                set(next);
              }}
            />
            <span className="name" title={label || t('heat.filterPanel.empty')}>
              {label || <em style={{ opacity: 0.5 }}>{t('heat.filterPanel.empty')}</em>}
            </span>
            {sizes && <span className="sign">{t('heat.teamsList.size', { count: int(sizes[i] ?? 0) })}</span>}
          </div>
        );
      }} />
      <div className="row">
        <button onClick={() => set(new Set(labels.map((_, i) => i)))}>{t('heat.filterPanel.all')}</button>
        {labels.length <= 4 && labels.map((label, i) =>
          label ? (
            <button key={i} title={t('heat.filterPanel.onlyTeamTitle', { team: label })} onClick={() => set(new Set([i]))}>
              {t('heat.filterPanel.onlyTeam', { team: label })}
            </button>
          ) : null,
        )}
      </div>
    </div>
  );
}

/**
 * Columns left in the files at load (`data/columnStore.ts`), or evicted since:
 * read on a click here, or as soon as a filter or the split asks for one.
 */
function LaterColumns({ later }: { later: ColumnEntry[] }) {
  return (
    <div className="field" data-testid="columns-later">
      <div className="label">
        <span>{t('heat.filterPanel.later.title')}</span>
      </div>
      <div className="hint">{t('heat.filterPanel.later.hint')}</div>
      {[...later]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((e) => (
          <div className="row" key={e.name} data-testid={`later-${e.name}`}>
            <span style={{ flex: 1 }} title={e.name}>
              {columnLabel(e.name)}
              {e.state === 'evicted' && <span className="hint"> · {t('heat.filterPanel.later.evicted')}</span>}
            </span>
            {e.state === 'loading' ? (
              <span className="val">{t('heat.filterPanel.later.reading', { percent: num(e.fraction * 100, 0) })}</span>
            ) : (
              <button onClick={() => void retryColumn(e.name)}>{t('heat.filterPanel.later.read')}</button>
            )}
            {e.state === 'error' && (
              <div className="hint" style={{ color: 'var(--bad)' }}>
                {t('heat.filterPanel.later.failed', { reason: e.error ?? '' })}
              </div>
            )}
          </div>
        ))}
    </div>
  );
}

export function FilterRow({
  attr,
  spec,
  onChange,
}: {
  attr: AttributeColumn;
  spec: FilterSpec | undefined;
  onChange: (next: FilterSpec | null) => void;
}) {
  const active = !!spec;
  const title = columnLabel(attr.name);
  const outcome = outcomeKind(attr);

  if (outcome === 'round' || outcome === 'match') {
    // A 0/1 outcome: won, lost or either, rather than a range over 0 to 1.
    const on = spec && spec.kind === 'range' ? (spec.min >= 0.5 ? 'won' : spec.max < 0.5 ? 'lost' : 'any') : 'any';
    const pick = (v: 'any' | 'won' | 'lost') =>
      onChange(v === 'any' ? null : { kind: 'range', column: attr.name, min: v === 'won' ? 1 : 0, max: v === 'won' ? 1 : 0 });
    return (
      <div className="field" data-testid={`outcome-${outcome}`}>
        <div className="label">
          <span>{title}</span>
        </div>
        <Segmented
          value={on}
          onChange={pick}
          options={[
            { value: 'any', label: t('heat.filterPanel.outcome.any') },
            { value: 'won', label: t('heat.filterPanel.outcome.won') },
            { value: 'lost', label: t('heat.filterPanel.outcome.lost') },
          ]}
        />
      </div>
    );
  }

  if (attr.kind === 'number') {
    const min = spec && spec.kind === 'range' ? spec.min : attr.min;
    const max = spec && spec.kind === 'range' ? spec.max : attr.max;
    const picks = roundPicks(attr);
    const span = attr.max - attr.min || 1;
    // Round 3 is a whole number: no slider stops at 3.24.
    const whole = ROUND_NUMBER.test(attr.name.trim());
    return (
      <div className="field">
        <div className="label">
          <span>{title}</span>
          <span className="val">
            {picks && spec?.kind === 'categories' ? roundsWords(spec.allowed) : (active ? [min, max] : [attr.min, attr.max]).map(whole ? int : fmt).join(' … ')}
          </span>
        </div>
        <div className="row">
          <NumberBox
            className="narrow"
            value={min}
            digits={whole ? 0 : 4}
            step={whole ? 1 : span / 100}
            onChange={(v) => onChange({ kind: 'range', column: attr.name, min: v, max })}
          />
          <input
            type="range"
            min={attr.min}
            max={attr.max}
            step={whole ? 1 : span / 1000}
            value={min}
            onChange={(e) =>
              onChange({
                kind: 'range',
                column: attr.name,
                min: Number(e.target.value),
                max: Math.max(Number(e.target.value), max),
              })
            }
          />
        </div>
        <div className="row">
          <NumberBox
            className="narrow"
            value={max}
            digits={whole ? 0 : 4}
            step={whole ? 1 : span / 100}
            onChange={(v) => onChange({ kind: 'range', column: attr.name, min, max: v })}
          />
          <input
            type="range"
            min={attr.min}
            max={attr.max}
            step={whole ? 1 : span / 1000}
            value={max}
            onChange={(e) =>
              onChange({
                kind: 'range',
                column: attr.name,
                min: Math.min(min, Number(e.target.value)),
                max: Number(e.target.value),
              })
            }
          />
        </div>
        {picks && <RoundPick column={attr.name} values={picks} spec={spec} onChange={onChange} />}
        {active && (
          <button className="del" onClick={() => onChange(null)}>
            {t('heat.filterPanel.reset', { column: title })}
          </button>
        )}
      </div>
    );
  }

  return <CategoryRow attr={attr} spec={spec} title={title} onChange={onChange} />;
}

/** The most rounds offered one by one; a column of more is picked by its from-to alone. */
const ROUND_PICKS = 60;

/** The round numbers of a round column, to pick one by one (DESIGN.md no. 36); null for any other column. */
export function roundPicks(attr: Pick<AttributeColumn, 'name' | 'kind' | 'min' | 'max'>): number[] | null {
  if (attr.kind !== 'number' || !ROUND_NUMBER.test(attr.name.trim()) || !filterIds({ ...attr, categories: undefined })) return null;
  if (attr.max - attr.min + 1 > ROUND_PICKS) return null;
  return Array.from({ length: attr.max - attr.min + 1 }, (_, i) => attr.min + i);
}

/** Rounds picked one by one as the heading says them: "3, 7", "1–4, 9". */
export function roundsWords(rounds: readonly number[]): string {
  const out: string[] = [];
  const v = [...new Set(rounds)].sort((a, b) => a - b);
  for (let i = 0; i < v.length; ) {
    let j = i;
    while (v[j + 1] === v[j] + 1) j++;
    if (j - i > 1) out.push(`${int(v[i])}–${int(v[j])}`);
    else for (let k = i; k <= j; k++) out.push(int(v[k]));
    i = j + 1;
  }
  return out.join(', ');
}

/** The rounds a filter lets through: picked one by one, or a from-to; null for every round. */
export function roundsLetThrough(spec: FilterSpec | undefined, values: readonly number[]): number[] | null {
  if (!spec) return null;
  if (spec.kind === 'categories') return values.filter((v) => spec.allowed.includes(v));
  if (spec.kind === 'range') return values.filter((v) => v >= spec.min && v <= spec.max);
  return null;
}

/** The next filter after a click on round `v`: on or off; every round on or none is no filter. Shift: from the last picked to `v`. */
export function toggleRound(column: string, spec: FilterSpec | undefined, values: readonly number[], v: number, span = false): FilterSpec | null {
  const now = roundsLetThrough(spec, values) ?? [];
  let next: number[];
  if (span && now.length) {
    const last = now[now.length - 1];
    const [a, b] = last < v ? [last, v] : [v, last];
    next = [...new Set([...now, ...values.filter((x) => x >= a && x <= b)])];
  } else next = now.includes(v) ? now.filter((x) => x !== v) : [...now, v];
  next.sort((a, b) => a - b);
  if (!next.length || next.length === values.length) return null;
  return { kind: 'categories', column, allowed: next };
}

/** One button per round: 3 and 7 together, not only from-to (DESIGN.md no. 36). */
export function RoundPick({ column, values, spec, onChange }: { column: string; values: number[]; spec: FilterSpec | undefined; onChange: (next: FilterSpec | null) => void }) {
  const through = new Set(roundsLetThrough(spec, values) ?? []);
  return (
    <div className="round-pick" role="group" aria-label={t('heat.filterPanel.roundPick')} title={t('heat.filterPanel.roundPickTitle')} data-testid="round-pick">
      {values.map((v) => (
        <button key={v} type="button" className={through.has(v) ? 'on' : ''} aria-pressed={through.has(v)} onClick={(e) => onChange(toggleRound(column, spec, values, v, e.shiftKey))}>
          {int(v)}
        </button>
      ))}
    </div>
  );
}

/** A category column's values to tick, sorted by name, by rows or as the data lists them. */
function CategoryRow({
  attr,
  spec,
  title,
  onChange,
}: {
  attr: AttributeColumn;
  spec: FilterSpec | undefined;
  title: string;
  onChange: (next: FilterSpec | null) => void;
}) {
  const [query, setQuery] = useState('');
  const categories = attr.categories ?? [];
  const indices = useMemo(() => categories.map((_, i) => i), [categories]);
  const sort = useSort<number>(
    'filter.values',
    [
      { id: 'name', label: t('ui.sort.name'), key: (i) => valueLabel(attr.name, categories[i]) },
      { id: 'count', label: t('ui.sort.rows'), key: (i) => counts?.[i], kind: 'number' },
      { id: 'order', label: t('ui.sort.order'), key: null },
    ],
    'name',
  );
  const counts = useCategoryCounts(attr.name, sort.by === 'count' && categories.length > 1);
  const order = useSorted(indices, sort, [counts, categories]);
  const allowed = new Set(
    spec && spec.kind === 'categories' ? spec.allowed : categories.map((_, i) => i),
  );
  const setAllowed = (next: Set<number>) => {
    if (next.size === categories.length) onChange(null);
    else onChange({ kind: 'categories', column: attr.name, allowed: [...next] });
  };
  const q = query.trim().toLowerCase();
  const shown = (label: string) => !q || label.toLowerCase().includes(q) || valueLabel(attr.name, label).toLowerCase().includes(q);
  const listed = q ? order.filter((i) => shown(categories[i])) : order;

  return (
    <div className="field">
      <div className="label">
        <span>{title}</span>
        <span className="val">
          {allowed.size}/{categories.length}
        </span>
      </div>
      {categories.length > SEARCH_FROM && (
        <input type="text" placeholder={t('heat.filterPanel.search', { count: categories.length })} value={query} onChange={(e) => setQuery(e.target.value)} />
      )}
      {categories.length > 1 && <SortControl sort={sort} />}
      <LongList count={listed.length} maxHeight={150} row={(k) => {
        const i = listed[k];
        return (
          <div className="team-row" key={i}>
            <input
              type="checkbox"
              checked={allowed.has(i)}
              onChange={(e) => {
                const next = new Set(allowed);
                if (e.target.checked) next.add(i);
                else next.delete(i);
                setAllowed(next);
              }}
            />
            <span className="name" title={categories[i] || t('heat.filterPanel.empty')}>
              {categories[i] ? valueLabel(attr.name, categories[i]) : <em style={{ opacity: 0.5 }}>{t('heat.filterPanel.empty')}</em>}
            </span>
            {counts && <span className="sign">{int(counts[i])}</span>}
          </div>
        );
      }} />
      <div className="row">
        <button onClick={() => setAllowed(new Set(categories.map((_, i) => i)))}>
          {t('heat.filterPanel.all')}
        </button>
        <button onClick={() => setAllowed(new Set())}>{t('heat.filterPanel.none')}</button>
        {query && (
          <button onClick={() => setAllowed(new Set(categories.flatMap((l, i) => (shown(l) ? [i] : []))))}>{t('heat.filterPanel.onlyShown')}</button>
        )}
      </div>
    </div>
  );
}

/**
 * Quick filters for Rainbow Six Siege matches (`heat3d-r6-replay`'s columns):
 * the marks on the level, those a shooter or a weapon class was worked out
 * for, the plant and defuse attempts, the interrupted ones, the
 * reinforcements. Each sets the filters on the event column (and the column
 * it needs filled); the other filters stay. Shown only where the data has
 * Siege's mark columns.
 */
const SIEGE_PRESETS: { id: string; events: string[]; filled?: string }[] = [
  { id: 'marks', events: ['impact'] },
  { id: 'marksShooter', events: ['impact'], filled: 'byPlayer' },
  { id: 'marksWeapon', events: ['impact'], filled: 'byItemClass' },
  { id: 'attempts', events: ['plant_start', 'plant', 'plant_interrupted', 'defuse_start', 'defuse', 'defuse_interrupted'] },
  { id: 'interrupted', events: ['plant_interrupted', 'defuse_interrupted'] },
  { id: 'reinforce', events: ['reinforce'] },
];
const SIEGE_COLUMNS = ['event', ...new Set(SIEGE_PRESETS.flatMap((p) => (p.filled ? [p.filled] : [])))];

function SiegePresets({ attrs, filters, setFilters }: { attrs: AttributeColumn[]; filters: FilterSpec[]; setFilters: (f: FilterSpec[]) => void }) {
  const event = attrs.find((a) => a.name === 'event' && a.kind === 'category');
  if (!event || !attrs.some((a) => a.name === 'markKind')) return null;
  const labels = event.categories ?? [];
  const shown = SIEGE_PRESETS.filter((p) => p.events.some((e) => labels.includes(e)) && (!p.filled || attrs.some((a) => a.name === p.filled)));
  if (!shown.length) return null;
  const apply = (p: (typeof SIEGE_PRESETS)[number]) => {
    const rest = filters.filter((f) => !((f.kind === 'range' || f.kind === 'categories') && SIEGE_COLUMNS.includes(f.column)));
    const next: FilterSpec[] = [{ kind: 'categories', column: 'event', allowed: labels.flatMap((l, i) => (p.events.includes(l) ? [i] : [])) }];
    const filled = p.filled ? attrs.find((a) => a.name === p.filled) : undefined;
    if (filled) next.push({ kind: 'categories', column: filled.name, allowed: (filled.categories ?? []).flatMap((l, i) => (l ? [i] : [])) });
    setFilters([...rest, ...next]);
  };
  return (
    <div className="field" data-testid="siege-presets">
      <div className="label">
        <span>{t('heat.filterPanel.siege.title')}</span>
      </div>
      <div className="row" style={{ flexWrap: 'wrap', gap: 4 }}>
        {shown.map((p) => (
          <button key={p.id} title={t(`heat.filterPanel.siege.${p.id}Title`)} onClick={() => apply(p)}>
            {t(`heat.filterPanel.siege.${p.id}`)}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Lists longer than this get a search box. */
const SEARCH_FROM = 12;

/** The message key part for each column the load adds (`data/canonical.ts`). */

/** Where a column is listed: the viewer's own columns first, then the outcome (`data/outcome.ts`), then the rest. */
function listOrder(a: AttributeColumn): number {
  if (isCanonical(a.name)) return 0;
  const o = outcomeKind(a);
  if (ROUND_NUMBER.test(a.name.trim())) return 1;
  return o === 'round' ? 2 : o === 'match' ? 3 : o === 'reason' ? 4 : 5;
}

/** The columns in the order the panel lists them. */
export function listed(attrs: readonly AttributeColumn[]): AttributeColumn[] {
  return [...attrs].sort((a, b) => listOrder(a) - listOrder(b));
}

/** A column's name as the panel says it: an added column's or an outcome column's in the viewer's language. */
export function columnLabel(name: string): string {
  if (name === CANON.event) return t('heat.filterPanel.col.event');
  if (name === CANON.actor) return t('heat.filterPanel.col.actor');
  if (name === CANON.vehicleClass) return t('heat.filterPanel.col.vehicleClass');
  if (name === CANON.targetClass) return t('heat.filterPanel.col.targetClass');
  // Named only, so a column that turns out not to be 0/1 keeps its file name in the list it is drawn by.
  const o = outcomeKind({ name, kind: END_REASON.test(name.trim()) ? 'category' : 'number', min: 0, max: 1 });
  if (o === 'round') return t('heat.filterPanel.col.roundWon');
  if (o === 'match') return t('heat.filterPanel.col.matchWon');
  if (o === 'reason') return t('heat.filterPanel.col.endReason');
  if (ROUND_NUMBER.test(name.trim())) return t('heat.filterPanel.col.round');
  const known = KNOWN_COLUMNS[name.trim().toLowerCase().replace(/[\s_-]/g, '')];
  return known ? t(`heat.filterPanel.col.${known}`) : name;
}

/**
 * Columns many games' recordings share, by their name without spaces, `_` or `-`: said in the viewer's language. A
 * game's own column keeps its name as the file has it.
 */
export const KNOWN_COLUMNS: Readonly<Record<string, string>> = {
  weapon: 'weapon', weaponname: 'weapon', weapontype: 'weaponType', weaponclass: 'weaponType',
  side: 'side', team: 'team', teamname: 'team',
  other: 'other', othername: 'other', victim: 'other', victimname: 'other', targetname: 'other',
  player: 'player', playername: 'player',
  speed: 'speed', distance: 'distance', range: 'distance', health: 'health', hp: 'health', armor: 'armour', armour: 'armour',
  helmet: 'helmet', inventory: 'inventory', map: 'map', mapname: 'map', vehicle: 'vehicle', vehiclename: 'vehicle',
  hero: 'hero', agent: 'hero', altitude: 'altitude', alt: 'altitude', money: 'money', cash: 'money', balance: 'money',
  earncredits: 'earned', costspentcredits: 'spent', duckamount: 'crouch',
  event: 'eventRaw', events: 'eventRaw', eventname: 'eventRaw',
};


function fmt(v: number): string {
  if (!Number.isFinite(v)) return '—';
  const a = Math.abs(v);
  if (a >= 1e6) {
    const [mantissa, exponent] = v.toExponential(2).split('e');
    return `${num(Number(mantissa), 2)}e${exponent}`;
  }
  return num(v, a >= 100 ? 0 : a >= 1 ? 2 : 3);
}

/** Rows counted per slice of the time-sliced count, so a frame never waits on it. */

/**
 * How many rows hold each value of a category column, counted only when the
 * list is sorted by it: a slice of rows per task, so 86M rows take a moment
 * without a frame of the 3D view lost. Kept per column for the dataset.
 */
function useCategoryCounts(column: string, wanted: boolean): Uint32Array | null {
  const dataset = useStore((s) => s.dataset);
  const attr = wanted ? dataset?.attrs.find((a) => a.name === column && a.kind === 'category') : undefined;
  const [counted, setCounted] = useState<AttributeColumn | null>(null);
  useEffect(() => {
    if (!attr || tallyKnown(attr)) return;
    const steps = tallySteps(attr);
    let timer = 0;
    const step = () => {
      if (steps.next().done) setCounted(attr);
      else timer = window.setTimeout(step, 0);
    };
    timer = window.setTimeout(step, 0);
    return () => window.clearTimeout(timer);
  }, [attr, counted]);
  return attr ? tallyKnown(attr) : null;
}
