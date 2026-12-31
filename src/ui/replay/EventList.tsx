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
import { defaultKindsOf, eventBurstsSteps, eventKinds, eventRowsSteps, eventText, eventWords, wholeEvent, type EventBursts, type EventRows } from './replayData';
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
import { WindowedList } from '../WindowedList';
import { dataKey } from '../../notes/anchors';
import { cell, rowReader } from '../../data/packed';

/** The chip of the battles' captures (`objectives.ts`), apart from the data's own event kinds. */
const CAPTURE = '@capture';

const NO_CAPTURES: CaptureMark[] = [];

function attr(d: Dataset, name: string): AttributeColumn | undefined {
  return d.attrs.find((a) => a.name.trim().toLowerCase() === name);
}

function textAt(a: AttributeColumn | undefined, row: number): string {
  if (!a?.categories) return '';
  return a.categories[cell(a, row)] ?? '';
}

export { eventWords };

interface Listed {
  /** Indices into the events. */
  all: Uint32Array;
  bursts: EventBursts;
}
const NO_LISTED: Listed = { all: new Uint32Array(0), bursts: { first: new Uint32Array(0), count: new Uint32Array(0), span: new Float32Array(0) } };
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
  const out = new Uint32Array(events.rows.length);
  let n = 0;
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
    out[n++] = i;
  }
  yield;
  // A burst of the same by the same against the same is one line.
  const other = attr(dataset, 'other');
  const against = other?.categories ? rowReader(other) : () => 0;
  const others = (other?.categories?.length ?? 0) + 1;
  const all = out.slice(0, n);
  const bursts = yield* eventBurstsSteps(dataset, events, all, (i) => ((events.persons[i] >= 0 ? index.personUnit[events.persons[i]] : -1) + 1) * others + against(events.rows[i]));
  return { all, bursts };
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

  const defaults = useMemo(() => [...(events ? defaultKindsOf(events) : []), ...(captures.length ? [CAPTURE] : [])], [events, captures.length]);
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
  // Every line in time order, the sort then; the list puts those in sight on the page (`WindowedList`).
  const merged = useMemo(
    () => (dataset?.time && events ? linesOf(shown.first.length, (l) => dataset.time![events.rows[shown.first[l]]], capturesShown) : new Int32Array(0)),
    [dataset, events, shown, capturesShown],
  );
  const sort = useSort<number>(
    'replay.events',
    [
      { id: 'time', label: t('ui.sort.time'), key: null },
      { id: 'kind', label: t('ui.sort.kind'), key: (x) => (x < 0 ? t('objectives.events.chip') : events ? eventWords(events.labels.at(shown.first[x])) : null) },
      {
        id: 'player',
        label: t('ui.sort.player'),
        key: (x) => {
          if (x < 0 || !events || !index) return null;
          const p = events.persons[shown.first[x]];
          return p >= 0 ? index.units[index.personUnit[p]]?.name : null;
        },
      },
      { id: 'count', label: t('ui.sort.count'), key: (x) => (x < 0 ? 1 : shown.count[x]), kind: 'number' },
    ],
    'time',
  );
  const lines = useSorted(merged, sort, [events, index]);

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
    <Section title={t('replay.events.title')} defaultOpen right={<span className="count">{int(shown.first.length + capturesShown.length)}</span>}>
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
                Array.from(listed.all, (i) => {
                  const row = events.rows[i];
                  const p = events.persons[i];
                  return {
                    time: time[row] - start,
                    event: wholeEvent(events, i),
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
      <WindowedList
        className="replay-events event-list"
        items={lines}
        row={(item) => {
          if (item < 0) {
            const c = capturesShown[-1 - item];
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
          const i = shown.first[item];
          const many = shown.count[item];
          const row = events.rows[i];
          const p = events.persons[i];
          const u = p >= 0 ? index.units[index.personUnit[p]] : undefined;
          const extra = [eventText(events.texts.at(i)), textAt(weaponName, row).trim() || textAt(weapon, row), partyName(dataset, textAt(other, row), known)].filter(Boolean);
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
                <b translate="no">{eventWords(events.labels.at(i))}</b>
                {many > 1 && <span className="burst"> ×{int(many)}</span>}
                {u ? ` · ${u.name}` : ''}
                {extra.length ? <span className="dim"> · {extra.join(' · ')}</span> : null}
                <NoteBadge anchor={`row:${dkey}:${row}`} still />
              </span>
            </button>
          );
        }}
      />
      {shown.first.length === 0 && capturesShown.length === 0 && <div className="hint">{t('replay.events.none')}</div>}
    </Section>
  );
}

/** The bursts and the captures, each in time order, as one list in time order: a burst's number, or -1 - n for capture n. */
export function linesOf(bursts: number, time: (l: number) => number, captures: readonly { t: number }[]): Int32Array {
  const out = new Int32Array(bursts + captures.length);
  let i = 0;
  let j = 0;
  for (let k = 0; k < out.length; k++) out[k] = j >= captures.length || (i < bursts && time(i) <= captures[j].t) ? i++ : -1 - j++;
  return out;
}
