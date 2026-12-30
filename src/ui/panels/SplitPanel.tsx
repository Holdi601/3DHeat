import { useEffect, useMemo, useRef } from 'react';
import { SOURCE_COLUMN } from '../../data/builder';
import { categoryRowCounts, defaultSplitRule } from '../../data/validate';
import { heatModeFor } from '../../data/lines';
import { buildSplitTable } from '../../render/filterTables';
import { useStore } from '../../state/store';
import { useSplitStatus } from '../../state/splitStatus';
import type { AttributeColumn, SplitRule } from '../../state/types';
import { Check, NumberField, Rich, Section, Segmented, Select, Slider } from '../controls';
import { outcomeColumns } from '../../data/outcome';
import { overallShare } from '../../render/rateMap';
import { int, num, t, useLang } from '../../i18n';
import { BreakdownButton } from '../breakdown/BreakdownPanel';
import { SortControl } from '../sort/SortControl';
import { useTileHeat } from '../../render/heatTiles/tileHeat';
import { tileSides } from '../../render/heatTiles/channels';
import { useSort, useSorted } from '../sort/useSort';

/** Stable empty list, so the memo above does not invalidate on every render. */
const EMPTY_ATTRS: AttributeColumn[] = [];

/** Most values to list with +/- buttons before it stops being an interface. */
const MAX_LISTED_VALUES = 200;

/**
 * Which two populations difference mode subtracts.
 *
 * Difference mode is only as useful as the comparison you can express with it, so
 * the split is a predicate over any retained column rather than groups alone.
 * Comparing two files works through the same control, because loading more than
 * one file retains the origin as an ordinary column.
 */
/**
 * A column as a panel's props see it, without its rows. In a development build React
 * walks a changed prop key by key for its performance tracks; a typed array of 86M rows
 * made that 86M string keys, a minute's hang and an out-of-memory crash of the tab.
 */
const NO_ROWS = new Float32Array(0);

/** The tile split's choice of the groups, apart from any column's name. */
const TILE_GROUPS = '\u0000groups';

/**
 * The difference of heat from tiles alone: split by group (the sides the teams
 * list's, else the first half against the rest) or by another of the pick's
 * columns - a text column's values put on + or −, a numeric column's two ranges -
 * the pyramid asked for again split by it; drawn as a difference or as the share
 * of + (the rate map).
 */
function TileSplit({ groups }: { groups: readonly string[] }) {
  const rate = useStore((s) => s.heat.splitRate);
  const patchHeat = useStore((s) => s.patchHeat);
  const positive = useStore((s) => s.positiveTeams);
  const negative = useStore((s) => s.negativeTeams);
  const visibility = useStore((s) => s.teamVisibility);
  const split = useStore((s) => s.split);
  const setSplit = useStore((s) => s.setSplit);
  const channels = useTileHeat((s) => s.channels);
  const columns = useTileHeat((s) => s.columns);
  const groupColumn = useTileHeat((s) => s.groupColumn);
  const splitColumn = useTileHeat((s) => s.splitColumn);
  const lang = useLang();
  const other = channels.length > 0 && channels[channels.length - 1] === '';
  const byGroup = split.kind === 'teams';
  const sides = byGroup ? tileSides({ names: groups, groups: null, mode: 'heat-difference', teamSign: null, positive, negative, visibility, splitMode: 0, splitScale: [1, 1], teamColors: false, other }) : null;
  const names = (sign: number) => groups.filter((g, i) => g !== '' && sides?.[i] === sign).join(', ') || '-';
  const options = useMemo(
    () => [
      ...(groupColumn ? [{ value: TILE_GROUPS, label: t('heat.splitPanel.tileGroups', { column: groupColumn }) }] : []),
      ...columns.map((c) => ({
        value: c.name,
        label: c.numeric ? t('heat.splitPanel.numericColumn', { column: c.name }) : t('heat.splitPanel.textColumn', { column: c.name }),
      })),
    ],
    // The language too: the labels are words.
    [columns, groupColumn, lang],
  );
  const choose = (name: string | null) => {
    if (!name || name === TILE_GROUPS) {
      setSplit({ kind: 'teams' });
      return;
    }
    const c = columns.find((k) => k.name === name);
    if (!c) return;
    if (c.numeric) {
      // Halved at the middle of the sample's values, as a loaded column is.
      const mid = (c.min + c.max) / 2;
      setSplit({ kind: 'range', column: c.name, positive: [c.min, mid], negative: [mid, c.max] });
    } else {
      setSplit({ kind: 'categories', column: c.name, positive: [], negative: [], labels: [] });
    }
  };
  // The pyramid's channels are the chosen column's: its values are the list.
  const ready = !byGroup && splitColumn === split.column;
  const values = ready && split.kind === 'categories' ? channels.filter((v) => v !== '') : [];
  // A text column chosen: its first value on +, its second on −, once the core has named them (once per column).
  const defaulted = useRef('');
  useEffect(() => {
    if (split.kind !== 'categories' || values.length < 2 || defaulted.current === split.column) return;
    defaulted.current = split.column;
    if (split.positive.length + split.negative.length > 0) return;
    setSplit({ ...split, labels: [...values], positive: [0], negative: [1] });
  }, [split, values, setSplit]);
  const columnChoice = options.length > (groupColumn ? 1 : 0) && (
    <Select label={t('heat.splitPanel.splitBy')} value={byGroup ? (groupColumn ? TILE_GROUPS : '') : split.column} options={options} onChange={choose} />
  );
  return (
    <Section title={t('heat.splitPanel.title')} defaultOpen>
      {columnChoice}
      {byGroup && (
        <div className="hint" data-testid="tile-split-sides">
          {t('heat.splitPanel.tileSides', { plus: names(1), minus: names(-1) })}
        </div>
      )}
      {!byGroup && !ready && (
        <div className="hint" data-testid="tile-split-counting">
          {t('heat.splitPanel.tileCounting', { column: split.column })}
        </div>
      )}
      {ready && split.kind === 'categories' && <TileValues rule={split} values={values} other={other} onChange={setSplit} />}
      {!byGroup && split.kind === 'range' && <TileRanges rule={split} column={columns.find((c) => c.name === split.column)} onChange={setSplit} />}
      <Segmented
        value={rate ? 'rate' : 'diff'}
        onChange={(v) => patchHeat({ splitRate: v === 'rate' })}
        options={[
          { value: 'diff', label: t('heat.splitPanel.showDiff'), title: t('heat.splitPanel.showDiffTitle') },
          { value: 'rate', label: t('heat.splitPanel.showRate'), title: t('heat.splitPanel.showRateTitle') },
        ]}
      />
    </Section>
  );
}

/** A text column's values (the tile pyramid's channels) put on + or −; the rule's indices are into its `labels`. */
function TileValues({
  rule,
  values,
  other,
  onChange,
}: {
  rule: Extract<SplitRule, { kind: 'categories' }>;
  values: readonly string[];
  other: boolean;
  onChange: (r: SplitRule) => void;
}) {
  const labels = rule.labels ?? [];
  const sideOf = (v: string) => {
    const i = labels.indexOf(v);
    return i < 0 ? 'none' : rule.positive.includes(i) ? 'plus' : rule.negative.includes(i) ? 'minus' : 'none';
  };
  const assign = (v: string, side: 'plus' | 'minus' | 'none') => {
    // Labels only grow, so the indices already on a side keep their values.
    const next = labels.includes(v) ? [...labels] : [...labels, v];
    const i = next.indexOf(v);
    const p = rule.positive.filter((k) => k !== i);
    const n = rule.negative.filter((k) => k !== i);
    if (side === 'plus') p.push(i);
    if (side === 'minus') n.push(i);
    onChange({ ...rule, labels: next, positive: p.sort((a, b) => a - b), negative: n.sort((a, b) => a - b) });
  };
  const plus = values.filter((v) => sideOf(v) === 'plus').length;
  const minus = values.filter((v) => sideOf(v) === 'minus').length;
  return (
    <>
      <div className="row between">
        <span className="hint">{t('heat.splitPanel.counts', { plus: int(plus), minus: int(minus) })}</span>
        <button className="link" onClick={() => onChange({ ...rule, positive: [], negative: [] })}>
          {t('heat.splitPanel.clear')}
        </button>
      </div>
      <div className="team-list" data-testid="tile-split-values">
        {values.map((v) => {
          const side = sideOf(v);
          return (
            <div className="team-row" key={v}>
              <span className="name" title={v}>
                {v}
              </span>
              <div className="pm">
                <button className={`plus${side === 'plus' ? ' on' : ''}`} title={t('heat.splitPanel.positive')} onClick={() => assign(v, side === 'plus' ? 'none' : 'plus')}>
                  +
                </button>
                <button className={`minus${side === 'minus' ? ' on' : ''}`} title={t('heat.splitPanel.negative')} onClick={() => assign(v, side === 'minus' ? 'none' : 'minus')}>
                  −
                </button>
              </div>
            </div>
          );
        })}
      </div>
      {other && <div className="hint">{t('heat.splitPanel.tileOther')}</div>}
      {plus + minus === 0 && (
        <div className="hint" style={{ color: 'var(--warm)' }} data-testid="split-problem">
          <Rich text={t('heat.splitPanel.noSides')} />
        </div>
      )}
    </>
  );
}

/** A numeric column's two ranges, for heat from tiles (the span the file's sample shows). */
function TileRanges({
  rule,
  column,
  onChange,
}: {
  rule: Extract<SplitRule, { kind: 'range' }>;
  column: { min: number; max: number } | undefined;
  onChange: (r: SplitRule) => void;
}) {
  const set = (side: 'positive' | 'negative', which: 0 | 1, v: number) => {
    const next: [number, number] = [...rule[side]] as [number, number];
    next[which] = v;
    onChange({ ...rule, [side]: next });
  };
  return (
    <>
      <div className="hint">{t('heat.splitPanel.tileRangeHint')}</div>
      <div className="field">
        <div className="label">
          <span>{t('heat.splitPanel.positiveRange')}</span>
        </div>
        <div className="row">
          <NumberField label={t('heat.splitPanel.from')} value={rule.positive[0]} onChange={(v) => set('positive', 0, v)} />
          <NumberField label={t('heat.splitPanel.to')} value={rule.positive[1]} onChange={(v) => set('positive', 1, v)} />
        </div>
      </div>
      <div className="field">
        <div className="label">
          <span>{t('heat.splitPanel.negativeRange')}</span>
        </div>
        <div className="row">
          <NumberField label={t('heat.splitPanel.from')} value={rule.negative[0]} onChange={(v) => set('negative', 0, v)} />
          <NumberField label={t('heat.splitPanel.to')} value={rule.negative[1]} onChange={(v) => set('negative', 1, v)} />
        </div>
      </div>
      {column && column.max > column.min && (
        <button
          onClick={() => {
            const mid = (column.min + column.max) / 2;
            onChange({ ...rule, positive: [column.min, mid], negative: [mid, column.max] });
          }}
        >
          {t('heat.splitPanel.midpoint')}
        </button>
      )}
    </>
  );
}

export function SplitPanel() {
  const dataset = useStore((s) => s.dataset);
  const mode = useStore((s) => heatModeFor(s.mode, s.lines));
  const split = useStore((s) => s.split);
  const setSplit = useStore((s) => s.setSplit);
  const shares = useStore((s) => s.heat.splitShares);
  const rate = useStore((s) => s.heat.splitRate);
  const rateMin = useStore((s) => s.heat.rateMinSamples);
  const ratePrior = useStore((s) => s.heat.ratePrior);
  const rateSpan = useStore((s) => s.heat.rateSpan);
  const patchHeat = useStore((s) => s.patchHeat);
  const status = useSplitStatus();
  // Heat from tiles alone (no rows, or only the rows of a zoomed-in window): the tiles' split.
  const tileGroups = useTileHeat((s) => (s.on && s.channels.length > 1 ? s.channels : null));
  const tileSplit = useTileHeat((s) => s.on && (s.columns.length > 0 || !!s.groupColumn));
  const tileWindowRows = useTileHeat((s) => s.on && s.window !== 'tiles');

  // Hooks below run unconditionally: the early return that follows them depends
  // on the view mode, and a hook after it would change the hook count between
  // renders the moment the mode changes.
  const attrs = dataset?.attrs ?? EMPTY_ATTRS;
  const teamCount = dataset?.teamLabels.length ?? 0;
  const byName = useMemo(() => new Map(attrs.map((a) => [a.name, { ...a, data: NO_ROWS }])), [attrs]);
  const lang = useLang();
  const options = useMemo(
    () => [
      ...(teamCount > 0
        ? [{ value: ' teams', label: t('heat.splitPanel.group', { count: int(teamCount) }) }]
        : []),
      ...attrs.map((a) => ({
        value: a.name,
        label:
          a.name === SOURCE_COLUMN
            ? t('heat.splitPanel.compareLoads', { column: a.name })
            : a.kind === 'category'
              ? t('heat.splitPanel.categoryColumn', { column: a.name, count: a.categories?.length ?? 0 })
              : t('heat.splitPanel.numericColumn', { column: a.name }),
      })),
    ],
    // The language too: the labels are words.
    [attrs, teamCount, lang],
  );
  // Two groups of the Compare window: a line of the list while they are shown, no column to pick values of.
  const pair = split.kind === 'categories' ? split.pair : undefined;
  const choices = pair ? [...options, { value: (split as { column: string }).column, label: t('docks.counted.pair', { a: pair.groups[0].label, b: pair.groups[1].label }) }] : options;

  const current = split.kind === 'teams' ? ' teams' : split.column;
  // The outcome columns (data/outcome.ts), for the win-rate map's shortcuts.
  const outcome = useMemo(() => outcomeColumns(dataset), [dataset]);

  // Rows per value of the chosen column, read from the column itself (the
  // props below carry no rows; see NO_ROWS).
  const splitAttr = split.kind === 'teams' ? undefined : attrs.find((a) => a.name === split.column);
  const valueRows = useMemo(() => (splitAttr ? categoryRowCounts(splitAttr) : null), [splitAttr]);
  // Why the split draws nothing, when it does not; see buildSplitTable.
  const problem = useMemo(
    () => (dataset && mode === 'heat-difference' ? buildSplitTable(dataset, split).problem : null),
    [dataset, mode, split],
  );

  // Only meaningful in difference mode; showing it elsewhere invites people to
  // set it and wonder why nothing changed. After the hooks, so the hook count
  // stays the same whether or not the panel renders.
  if (mode !== 'heat-difference') return null;
  if (!dataset || (tileWindowRows && tileSplit)) return tileGroups || tileSplit ? <TileSplit groups={tileGroups ?? []} /> : null;

  const choose = (name: string | null) => {
    if (!name || name === ' teams') {
      setSplit({ kind: 'teams' });
      return;
    }
    // The column with its rows, so the default can leave out values no row has.
    const attr = attrs.find((a) => a.name === name);
    if (!attr) return;
    setSplit(defaultSplitRule(attr));
  };

  const sidesKnown = status.positive + status.negative > 0;

  return (
    <Section title={t('heat.splitPanel.title')} defaultOpen>
      <div className="hint">
        <Rich text={t('heat.splitPanel.hint')} />
      </div>
      <Select
        label={t('heat.splitPanel.splitBy')}
        value={current}
        options={choices}
        onChange={choose}
      />
      <div className="row" style={{ marginTop: 4 }}>
        <BreakdownButton region="view" />
      </div>
      {(outcome.round || outcome.match) && (
        <div className="row" data-testid="win-rate-buttons">
          {[outcome.round, outcome.match].map((col, i) =>
            col ? (
              <button
                key={col.name}
                title={t('heat.splitPanel.winRateTitle', { column: col.name })}
                onClick={() => {
                  // Won on +, lost on −, shown as the share won per place.
                  setSplit({ kind: 'range', column: col.name, positive: [1, 1], negative: [0, 0] });
                  patchHeat({ splitRate: true });
                }}
              >
                {t(i === 0 ? 'heat.splitPanel.winRateRound' : 'heat.splitPanel.winRateMatch')}
              </button>
            ) : null,
          )}
        </div>
      )}
      {(outcome.round || outcome.match) && (
        <div className="row" data-testid="won-vs-lost-buttons">
          {[outcome.round, outcome.match].map((col, i) =>
            col ? (
              <button
                key={col.name}
                data-testid={i === 0 ? 'won-vs-lost-round' : 'won-vs-lost-match'}
                title={t('heat.splitPanel.wonVsLostTitle', { column: col.name })}
                onClick={() => {
                  // The winning side's rows on +, the losing side's on −, as a difference: a match
                  // won against a match lost, so the side that lost more often is not hotter by numbers alone.
                  setSplit({ kind: 'range', column: col.name, positive: [1, 1], negative: [0, 0] });
                  patchHeat({ splitRate: false, splitShares: true, splitPer: dataset.sessionId && dataset.sessionLabels.length > 1 ? 'matches' : 'rows' });
                }}
              >
                {t(i === 0 ? 'heat.splitPanel.wonVsLostRound' : 'heat.splitPanel.wonVsLostMatch')}
              </button>
            ) : null,
          )}
        </div>
      )}
      <Segmented
        value={rate ? 'rate' : 'diff'}
        onChange={(v) => patchHeat({ splitRate: v === 'rate' })}
        options={[
          { value: 'diff', label: t('heat.splitPanel.showDiff'), title: t('heat.splitPanel.showDiffTitle') },
          { value: 'rate', label: t('heat.splitPanel.showRate'), title: t('heat.splitPanel.showRateTitle') },
        ]}
      />

      {split.kind === 'teams' && (
        <div className="hint">
          <Rich text={t('heat.splitPanel.teamsHint', { list: t('heat.teamsList.title') })} />
        </div>
      )}

      {split.kind === 'categories' && !pair && (
        <CategorySplit rule={split} attr={byName.get(split.column)} rows={valueRows} onChange={setSplit} />
      )}

      {split.kind === 'range' && (
        <RangeSplit rule={split} attr={byName.get(split.column)} onChange={setSplit} />
      )}

      {/* What the split draws: said rather than left to be inferred from the
          picture, because a split that draws nothing or one side only looks a
          lot like one that works. */}
      {problem === 'noSides' && (
        <div className="hint" style={{ color: 'var(--warm)' }} data-testid="split-problem">
          <Rich text={t('heat.splitPanel.noSides')} />
        </div>
      )}
      {problem === 'wrongKind' && split.kind !== 'teams' && (
        <div className="hint" style={{ color: 'var(--warm)' }} data-testid="split-problem">
          {t('heat.splitPanel.wrongKind', { column: split.column })}
        </div>
      )}
      {!problem && sidesKnown && (
        <div className="hint" data-testid="split-sides">
          <Rich
            text={t(status.exact ? 'heat.splitPanel.sides' : 'heat.splitPanel.sidesApprox', {
              plus: int(status.positive),
              minus: int(status.negative),
            })}
          />
        </div>
      )}
      {!problem && sidesKnown && (status.positive === 0 || status.negative === 0) && (
        <div className="hint" style={{ color: 'var(--warm)' }} data-testid="split-problem">
          <Rich text={t(status.positive === 0 ? 'heat.splitPanel.positiveEmpty' : 'heat.splitPanel.negativeEmpty')} />
        </div>
      )}
      {!problem && status.skippedChunks > 0 && (
        <div className="hint" style={{ color: 'var(--warm)' }} data-testid="split-problem">
          {t('heat.splitPanel.skipped', { skipped: int(status.skippedChunks), total: int(status.chunks) })}
        </div>
      )}
      {rate ? (
        <>
          {!problem && sidesKnown && (
            <div className="hint" data-testid="rate-overall">
              <Rich
                text={t('heat.splitPanel.rateOverall', {
                  pct: num(overallShare(status.positive, status.negative) * 100, 1),
                  rows: int(status.positive + status.negative),
                })}
              />
            </div>
          )}
          <Slider
            label={t('heat.splitPanel.rateSpan')}
            value={rateSpan * 100}
            min={2}
            max={50}
            step={1}
            format={(v) => t('heat.splitPanel.ratePoints', { points: num(v, 0) })}
            onChange={(v) => patchHeat({ rateSpan: v / 100 })}
          />
          <NumberField
            label={t('heat.splitPanel.rateMin')}
            value={rateMin}
            step={1}
            onChange={(v) => patchHeat({ rateMinSamples: Math.max(0, v) })}
          />
          <NumberField
            label={t('heat.splitPanel.ratePrior')}
            value={ratePrior}
            step={1}
            onChange={(v) => patchHeat({ ratePrior: Math.max(0, v) })}
            hint={t('heat.splitPanel.rateHint')}
          />
        </>
      ) : (
        <>
          <Check
            label={t('heat.splitPanel.shares')}
            checked={shares}
            onChange={(splitShares) => patchHeat({ splitShares })}
            title={t('heat.splitPanel.sharesHint')}
          />
          {shares && <div className="hint">{t('heat.splitPanel.sharesHint')}</div>}
        </>
      )}
    </Section>
  );
}

function CategorySplit({
  rule,
  attr,
  rows,
  onChange,
}: {
  rule: Extract<SplitRule, { kind: 'categories' }>;
  attr: AttributeColumn | undefined;
  /** Rows per value over the whole load, or null when not known. */
  rows: Uint32Array | null;
  onChange: (r: SplitRule) => void;
}) {
  const categories = attr?.categories;
  const indices = useMemo(() => (categories ?? []).map((_, i) => i), [categories]);
  const sort = useSort<number>(
    'split.values',
    [
      { id: 'name', label: t('ui.sort.name'), key: (i) => categories?.[i] },
      { id: 'rows', label: t('ui.sort.rows'), key: (i) => rows?.[i], kind: 'number' },
      { id: 'order', label: t('ui.sort.order'), key: null },
    ],
    'name',
  );
  const order = useSorted(indices, sort, [rows, categories]);
  if (!attr?.categories) {
    return <div className="hint">{t('heat.splitPanel.columnGone')}</div>;
  }
  const labels = attr.categories;
  // Assigning sides by hand stops being a workable interface long before the
  // shader's table runs out, so the list is capped and says so rather than
  // rendering thousands of rows nobody will scroll through.
  const shown = Math.min(labels.length, MAX_LISTED_VALUES);
  const pos = new Set(rule.positive);
  const neg = new Set(rule.negative);

  const assign = (i: number, side: 'plus' | 'minus' | 'none') => {
    const p = new Set(pos);
    const n = new Set(neg);
    p.delete(i);
    n.delete(i);
    if (side === 'plus') p.add(i);
    if (side === 'minus') n.add(i);
    onChange({
      ...rule,
      positive: [...p].sort((a, b) => a - b),
      negative: [...n].sort((a, b) => a - b),
    });
  };

  const unused = labels.length - pos.size - neg.size;
  const counts =
    unused > 0
      ? t('heat.splitPanel.countsUnused', { plus: int(pos.size), minus: int(neg.size), unused: int(unused) })
      : t('heat.splitPanel.counts', { plus: int(pos.size), minus: int(neg.size) });

  return (
    <>
      <div className="row between">
        <span className="hint">{counts}</span>
        <button
          className="link"
          onClick={() => onChange({ ...rule, positive: [], negative: [] })}
        >
          {t('heat.splitPanel.clear')}
        </button>
      </div>
      {labels.length > 1 && <SortControl sort={sort} />}
      <div className="team-list" data-testid="split-values">
        {order.slice(0, shown).map((i) => {
          const name = labels[i];
          const side = pos.has(i) ? 'plus' : neg.has(i) ? 'minus' : 'none';
          return (
            <div className="team-row" key={i}>
              <span className="name" title={name}>
                {name === '' ? t('heat.splitPanel.missing') : name}
              </span>
              {rows && <span className="sign">{int(rows[i] ?? 0)}</span>}
              <div className="pm">
                <button
                  className={`plus${side === 'plus' ? ' on' : ''}`}
                  title={t('heat.splitPanel.positive')}
                  onClick={() => assign(i, side === 'plus' ? 'none' : 'plus')}
                >
                  +
                </button>
                <button
                  className={`minus${side === 'minus' ? ' on' : ''}`}
                  title={t('heat.splitPanel.negative')}
                  onClick={() => assign(i, side === 'minus' ? 'none' : 'minus')}
                >
                  −
                </button>
              </div>
            </div>
          );
        })}
      </div>
      {shown < labels.length && (
        <div className="hint">
          {t('heat.splitPanel.capped', { shown: int(shown), count: labels.length })}
        </div>
      )}
    </>
  );
}

function RangeSplit({
  rule,
  attr,
  onChange,
}: {
  rule: Extract<SplitRule, { kind: 'range' }>;
  attr: AttributeColumn | undefined;
  onChange: (r: SplitRule) => void;
}) {
  if (!attr) return <div className="hint">{t('heat.splitPanel.columnGone')}</div>;
  const set = (side: 'positive' | 'negative', which: 0 | 1, v: number) => {
    const next: [number, number] = [...rule[side]] as [number, number];
    next[which] = v;
    onChange({ ...rule, [side]: next });
  };

  return (
    <>
      <div className="hint">
        {t('heat.splitPanel.rangeHint', { column: attr.name, min: fmt(attr.min), max: fmt(attr.max) })}
      </div>
      <div className="field">
        <div className="label">
          <span>{t('heat.splitPanel.positiveRange')}</span>
        </div>
        <div className="row">
          <NumberField label={t('heat.splitPanel.from')} value={rule.positive[0]} onChange={(v) => set('positive', 0, v)} />
          <NumberField label={t('heat.splitPanel.to')} value={rule.positive[1]} onChange={(v) => set('positive', 1, v)} />
        </div>
      </div>
      <div className="field">
        <div className="label">
          <span>{t('heat.splitPanel.negativeRange')}</span>
        </div>
        <div className="row">
          <NumberField label={t('heat.splitPanel.from')} value={rule.negative[0]} onChange={(v) => set('negative', 0, v)} />
          <NumberField label={t('heat.splitPanel.to')} value={rule.negative[1]} onChange={(v) => set('negative', 1, v)} />
        </div>
      </div>
      <button
        onClick={() => {
          const mid = (attr.min + attr.max) / 2;
          onChange({ ...rule, positive: [attr.min, mid], negative: [mid, attr.max] });
        }}
      >
        {t('heat.splitPanel.midpoint')}
      </button>
    </>
  );
}

function fmt(v: number): string {
  const a = Math.abs(v);
  return num(v, a >= 1000 ? 0 : a >= 1 ? 2 : 4);
}
