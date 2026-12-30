import { useMemo, useRef } from 'react';
import { useStore } from '../../state/store';
import { useReplayStore } from '../../state/replayStore';
import { useMatchStore } from '../../state/matchStore';
import type { AttributeColumn, Dataset, FilterSpec } from '../../state/types';
import { outcomeKind } from '../../data/outcome';
import { filterIsActive } from '../../render/filterTables';
import { int, t } from '../../i18n';
import { Check, Section } from '../controls';
import { download, eventsCsv } from './stats';
import { useEngine } from '../EngineContext';
import { defaultEventKinds, eventBursts, eventKinds, eventRowsSteps, eventText, eventWords, type EventBurst, type EventRows } from './replayData';
import { useSoon, useSoonWith } from '../useSoon';
import type { SliceJob } from '../../data/slices';
import { clock, useRowsDataset, withHeights } from './hooks';
import { partyName, sortUnits, unitsSteps, type UnitIndex } from './units';
import { rowsOf } from '../../state/lineage';
import { flyTo } from './replayView';
import { useObjectivesStore } from '../../state/objectivesStore';
import { captureMarks, objectiveSources, type CaptureMark } from '../../render/objectives';
import { SortControl } from '../sort/SortControl';
import { useSort, useSorted } from '../sort/useSort';
import { NoteBadge } from '../notes/NoteBadge';
import { useStagedCount } from '../Staged';
import { dataKey } from '../../notes/anchors';
import { cell, rowReader } from '../../data/packed';

/** The chip of the battles' captures (`objectives.ts`), apart from the data's own event kinds. */
const CAPTURE = '@capture';

const NO_CAPTURES: CaptureMark[] = [];

/** Lines the list shows at most; the filters narrow the rest. */
const MAX_ROWS = 600;

function attr(d: Dataset, name: string): AttributeColumn | undefined {
  return d.attrs.find((a) => a.name.trim().toLowerCase() === name);
}

function textAt(a: AttributeColumn | undefined, row: number): string {
  if (!a?.categories) return '';
  return a.categories[cell(a, row)] ?? '';
}

export { eventWords };

interface Listed {
  all: number[];
  bursts: EventBurst[];
}
const NO_LISTED: Listed = { all: [], bursts: [] };
/** Events gone through between the steps of `listedSteps` (a millisecond or two). */
const LIST_STEP = 1 << 14;

/**
 * The events the filters let through, and their bursts: a step at a time between frames. Worked out in the
 * list's render, a battle's 100,000 events held the frame the Match tab opened in for 12 ms.
 */
function* listedSteps(
  dataset: Dataset,
  events: EventRows,
  index: UnitIndex,
  filters: FilterSpec[],
  session: number,
  effective: readonly string[],
  unitKey: string | null,
): SliceJob<Listed> {
  const matchFilter = filters.find((f) => f.kind === 'categories' && f.column.trim().toLowerCase() === 'match');
  const matchCol = matchFilter && matchFilter.kind === 'categories' ? dataset.attrs.find((a) => a.name === matchFilter.column) : undefined;
  const allowedMatch = matchFilter && matchFilter.kind === 'categories' ? new Set(matchFilter.allowed) : null;
  // The outcome filters (round and match won or lost, how it ended) narrow
  // the events as they narrow the heat: an event row is its side's.
  const outcome = outcomeTests(dataset, filters);
  const kindSet = new Set(effective);
  // A flag per kind, tested by the event's kind number (`eventKinds`).
  const kinds = eventKinds(events);
  const wanted = Uint8Array.from(kinds.names, (n) => (kindSet.has(n) ? 1 : 0));
  const out: number[] = [];
  for (let i = 0; i < events.rows.length; i++) {
    if (i && i % LIST_STEP === 0) yield;
    if (!wanted[kinds.ids[i]]) continue;
    const row = events.rows[i];
    if (session >= 0 && dataset.sessionId && dataset.sessionId[row] !== session) continue;
    if (allowedMatch && matchCol && !allowedMatch.has(cell(matchCol, row))) continue;
    if (outcome.length && !outcome.every((ok) => ok(row))) continue;
    if (unitKey) {
      const p = events.persons[i];
      if (p < 0 || index.units[index.personUnit[p]]?.key !== unitKey) continue;
    }
    out.push(i);
  }
  yield;
  // A burst of the same by the same against the same is one line.
  const other = attr(dataset, 'other');
  return { all: out, bursts: eventBursts(dataset, events, out, (i) => `${events.persons[i] >= 0 ? index.personUnit[events.persons[i]] : -1}|${textAt(other, events.rows[i])}`) };
}

/**
 * The recording's events, in time order: a click goes to the moment and flies
 * the camera to where it happened. Filtered by kind and by unit, and to the
 * matches and round being played.
 */
/** Row tests for the filters on outcome columns (`data/outcome.ts`) that restrict anything. */
export function outcomeTests(d: Dataset, filters: readonly FilterSpec[]): ((row: number) => boolean)[] {
  const out: ((row: number) => boolean)[] = [];
  for (const f of filters) {
    if (f.kind !== 'range' && f.kind !== 'categories') continue;
    const a = d.attrs.find((x) => x.name === f.column);
    if (!a || !outcomeKind(a) || !filterIsActive(d, f)) continue;
    if (f.kind === 'range' && a.kind !== 'category') {
      const v = rowReader(a);
      out.push((r) => v(r) >= f.min && v(r) <= f.max);
    } else if (f.kind === 'categories' && a.kind === 'category') {
      const ok = new Set(f.allowed);
      const v = rowReader(a);
      out.push((r) => ok.has(v(r)));
    }
  }
  return out;
}

export function EventList() {
  const engine = useEngine();
  // The same across the ground fit's new heights (`useRowsDataset`): nothing here reads a height.
  const dataset = useRowsDataset();
  const filters = useStore((s) => s.filters);
  const session = useStore((s) => s.team.session);
  const kinds = useReplayStore((s) => s.eventKinds);
  const unitKey = useReplayStore((s) => s.eventUnit);
  const games = useMatchStore((s) => s.games);
  const lite = useObjectivesStore((s) => s.lite);
  const timelines = useObjectivesStore((s) => s.timelines);
  // Worked out between frames (`useSoon`): the list shows once they are.
  const events = useSoon(eventRowsSteps, dataset) ?? null;
  // The battles' captures: zone, side, moment, of the matches played.
  const captures = useMemo(() => (dataset ? captureMarks(dataset, objectiveSources(dataset, lite.length ? [...games, ...lite] : games, timelines, filters, session)) : []), [dataset, games, lite, timelines, filters, session]);
  // The unit index between frames (`useSoon`, one job for every asker), not in this render (32 ms on 17 matches).
  const index = useSoon(unitsSteps, dataset ? rowsOf(dataset) : null) ?? null;
  const dkey = useMemo(() => (dataset ? dataKey(dataset) : ''), [dataset]);

  // Every kind and how often it happens, for the chips.
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    if (events) {
      const k = eventKinds(events);
      for (let i = 0; i < k.names.length; i++) m.set(k.names[i], k.counts[i]);
    }
    if (captures.length) m.set(CAPTURE, captures.length);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [events, captures.length]);

  // The units that have events, for the unit filter.
  const actors = useMemo(() => {
    if (!events || !index) return [];
    const keys = new Set<string>();
    for (const p of events.persons) if (p >= 0 && index.personUnit[p] >= 0) keys.add(index.units[index.personUnit[p]].key);
    return sortUnits(index.units.filter((u) => keys.has(u.key)));
  }, [events, index]);

  const defaults = useMemo(() => [...(events ? defaultEventKinds(events.labels) : []), ...(captures.length ? [CAPTURE] : [])], [events, captures.length]);
  const effective = kinds ?? defaults;

  const pauseOnEvent = useReplayStore((s) => s.pauseOnEvent);
  // Worked out between frames (`listedSteps`); the last list stays on screen meanwhile.
  const fresh = useSoonWith(
    () => (dataset && events && index ? listedSteps(dataset, events, index, filters, session, effective, unitKey) : null),
    // `effective` by its contents.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [dataset, events, index, filters, session, effective.join('|'), unitKey],
  );
  const kept = useRef<{ events: EventRows; listed: Listed } | null>(null);
  if (fresh && events) kept.current = { events, listed: fresh };
  const listed = fresh ?? (kept.current && kept.current.events === events ? kept.current.listed : null) ?? NO_LISTED;
  const listReady = !!fresh || listed !== NO_LISTED;
  const shown = listed.bursts;
  const capturesShown = effective.includes(CAPTURE) ? captures : NO_CAPTURES;

  const kindSort = useSort<[string, number]>(
    'replay.eventKinds',
    [
      { id: 'name', label: t('ui.sort.name'), key: ([k]) => (k === CAPTURE ? t('objectives.events.chip') : eventWords(k)) },
      { id: 'count', label: t('ui.sort.count'), key: ([, n]) => n, kind: 'number' },
    ],
    'name',
  );
  const kindChips = useSorted(counts, kindSort);
  // Every line in time order, the sort then; the list shows the first MAX_ROWS of that.
  const merged = useMemo(
    () => (dataset?.time && events ? mergeByTime<EventBurst, CaptureMark>(shown, (b) => dataset.time![events.rows[b.first]], capturesShown, (c) => c.t) : []),
    [dataset, events, shown, capturesShown],
  );
  const sort = useSort<EventBurst | CaptureMark>(
    'replay.events',
    [
      { id: 'time', label: t('ui.sort.time'), key: null },
      { id: 'kind', label: t('ui.sort.kind'), key: (x) => ('zone' in x ? t('objectives.events.chip') : events ? eventWords(events.labels[x.first]) : null) },
      {
        id: 'player',
        label: t('ui.sort.player'),
        key: (x) => {
          if ('zone' in x || !events || !index) return null;
          const p = events.persons[x.first];
          return p >= 0 ? index.units[index.personUnit[p]]?.name : null;
        },
      },
      { id: 'count', label: t('ui.sort.count'), key: (x) => ('zone' in x ? 1 : x.count), kind: 'number' },
    ],
    'time',
  );
  const lines = useSorted(merged, sort, [events, index]);
  // Hundreds of rows made in one frame held it for ~28 ms as the list first filled: a few dozen a frame.
  const rowsShown = useStagedCount(Math.min(lines.length, MAX_ROWS), 40, 60);

  if (!dataset || !events || events.rows.length === 0 || !dataset.time || !index || !listReady) return null;
  // Names of the units a summary knows that have no track: what a bomb destroyed.
  const known = new Map<number, string>();
  for (const g of games) for (const [k, v] of g.unitNames) known.set(k, v);
  const time = dataset.time;
  const start = session >= 0 && dataset.sessionStart ? dataset.sessionStart[session] : dataset.timeRange[0];
  const other = attr(dataset, 'other');
  const weapon = attr(dataset, 'weapon');
  // The weapon's name as the game says it, where the converter wrote one (War Thunder's kills and deaths).
  const weaponName = attr(dataset, 'weaponname');
  const toggleKind = (k: string) => {
    const now = new Set(effective);
    if (now.has(k)) now.delete(k);
    else now.add(k);
    const same = now.size === defaults.length && defaults.every((d) => now.has(d));
    useReplayStore.getState().setEventFilter({ kinds: same ? null : [...now] });
  };

  return (
    <Section title={t('replay.events.title')} defaultOpen right={<span className="count">{int(shown.length + capturesShown.length)}</span>}>
      {counts.length > 1 && <SortControl sort={kindSort} />}
      <div className="chips">
        {kindChips.map(([k, n]) => (
          <button key={k} className={`chip${effective.includes(k) ? ' on' : ''}`} onClick={() => toggleKind(k)} translate={k === CAPTURE ? undefined : 'no'} title={t('replay.events.kindTitle')}>
            {k === CAPTURE ? t('objectives.events.chip') : eventWords(k)} <span className="dim">{int(n)}</span>
          </button>
        ))}
        {effective.length < counts.length && (
          <button className="chip link" onClick={() => useReplayStore.getState().setEventFilter({ kinds: counts.map(([c]) => c) })}>
            {t('replay.events.allKinds')}
          </button>
        )}
        {kinds && (
          <button className="chip link" onClick={() => useReplayStore.getState().setEventFilter({ kinds: null })} title={t('replay.events.defaultKindsTitle')}>
            {t('replay.events.defaultKinds')}
          </button>
        )}
      </div>
      <div className="field">
        <select value={unitKey ?? ''} onChange={(e) => useReplayStore.getState().setEventFilter({ unit: e.target.value || null })}>
          <option value="">{t('replay.events.everyone')}</option>
          {actors.map((u) => (
            <option key={u.key} value={u.key}>
              {u.name}
            </option>
          ))}
        </select>
      </div>
      <div className="row-buttons">
        <Check label={t('replay.events.pause')} checked={pauseOnEvent} onChange={(v) => useReplayStore.setState({ pauseOnEvent: v })} title={t('replay.events.pauseTitle')} />
        <button
          className="small"
          disabled={!listed.all.length}
          title={t('replay.events.csvTitle')}
          onClick={() =>
            download(
              `${dataset.name.replace(/\.[^.]+$/, '').replace(/[^\w.-]+/g, '_')}.events.csv`,
              eventsCsv(
                listed.all.map((i) => {
                  const row = events.rows[i];
                  const p = events.persons[i];
                  return {
                    time: time[row] - start,
                    event: events.texts[i] ? `${events.labels[i]}: ${events.texts[i]}` : events.labels[i],
                    unit: p >= 0 ? (index.units[index.personUnit[p]]?.name ?? '') : '',
                    other: partyName(dataset, textAt(other, row), known),
                    weapon: textAt(weaponName, row).trim() || textAt(weapon, row),
                  };
                }),
              ),
            )
          }
        >
          {t('replay.events.csv')}
        </button>
      </div>
      {merged.length > 1 && <SortControl sort={sort} />}
      <div className="replay-events event-list">
        {lines.slice(0, rowsShown).map((item) => {
          if ('zone' in item) {
            const c = item;
            return (
              <button
                key={`capture-${c.match}-${c.zone}-${c.t}`}
                onClick={() => {
                  useStore.getState().seek(c.t);
                  if (engine && Number.isFinite(c.x)) flyTo(engine, dataset, { x: c.x, y: c.y, z: c.z }, 400);
                }}
                title={t('replay.jump')}
              >
                <span>{clock(c.t - start)}</span>
                <span>
                  <b>{t(c.kind === 'captured' ? 'objectives.events.captured' : 'objectives.events.neutralised', { zone: c.zone, team: c.side ?? t('replay.team', { n: c.team }) })}</b>
                </span>
              </button>
            );
          }
          const b = item;
          const i = b.first;
          const row = events.rows[i];
          const p = events.persons[i];
          const u = p >= 0 ? index.units[index.personUnit[p]] : undefined;
          const extra = [eventText(events.texts[i]), textAt(weaponName, row).trim() || textAt(weapon, row), partyName(dataset, textAt(other, row), known)].filter(Boolean);
          return (
            <button
              key={row}
              onClick={() => {
                useStore.getState().seek(time[row]);
                const h = withHeights(dataset);
                if (engine) flyTo(engine, h, { x: h.px[row], y: h.py[row], z: h.pz[row] }, 220);
              }}
              title={t('replay.jump')}
            >
              <span>{clock(time[row] - start)}</span>
              <span>
                <b translate="no">{eventWords(events.labels[i])}</b>
                {b.count > 1 && <span className="burst"> ×{int(b.count)}</span>}
                {u ? ` · ${u.name}` : ''}
                {extra.length ? <span className="dim"> · {extra.join(' · ')}</span> : null}
                <NoteBadge anchor={`row:${dkey}:${row}`} still />
              </span>
            </button>
          );
        })}
        {lines.length > MAX_ROWS && <div className="hint">{t('replay.events.more', { count: lines.length - MAX_ROWS })}</div>}
        {shown.length === 0 && capturesShown.length === 0 && <div className="hint">{t('replay.events.none')}</div>}
      </div>
    </Section>
  );
}

/** Two lists, each in time order, as one in time order. */
function mergeByTime<A, B>(a: A[], ta: (x: A) => number, b: B[], tb: (x: B) => number): (A | B)[] {
  const out: (A | B)[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (j >= b.length || (i < a.length && ta(a[i]) <= tb(b[j]))) out.push(a[i++]);
    else out.push(b[j++]);
  }
  return out;
}
