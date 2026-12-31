/**
 * The viewer as the commands see it: every command goes through the same
 * stores the panels use, so what it did stands in the panels as if the user
 * had done it - a chip in the filters, an area in the areas' list, a chart at
 * its area - and can be changed there by hand.
 */

import { levelsOf } from './maps';
import { MODES } from './registry';
import { placesSteps } from './places';
import { CANON } from '../data/canonical';
import { rowReader } from '../data/packed';
import { inFrames } from '../data/slices';
import type { Engine } from '../render/engine';
import { toFilterSpec } from '../insights/apply';
import { armsIn, weaponColumn } from '../insights/conditions';
import { withoutPersonal } from '../insights/later';
import { startSearch, cancelSearch } from '../insights/search';
import { useInsights } from '../insights/store';
import { matchesOf, pickedMatches } from '../match/matches';
import { pickMatches } from '../match/pick';
import { requestLevel, useLevelRequest } from '../session/levelRequest';
import { useSessionStore } from '../session/store';
import { unloadLevel } from '../session/unload';
import { useRaceStore } from '../state/raceStore';
import { useStore } from '../state/store';
import { filterSlot } from '../state/filterSlot';
import type { Dataset, FilterSpec, ViewMode } from '../state/types';
import { filtersLocked } from '../ui/panels/FilterPanel';
import { insightText } from '../ui/insights/say';
import { pickInsight } from '../ui/insights/show';
import { useVersus } from '../ui/versus/VersusPanel';
import { builtinMetrics } from '../versus/metrics';
import { prepare, runVersus } from '../versus/run';
import { useSignStore } from '../volumes/signs/store';
import { currentScope } from '../volumes/scope';
import { useVolumeStore } from '../volumes/store';
import { shapeAnchor, volumeBounds, type Volume } from '../volumes/volume';
import { NO_VALUE, THE_OTHERS } from './types';
import type { ColumnInfo, CompareSide, CornerInfo, CountRow, DataInfo, FilterValue, Host, Json, Shot, Slot } from './types';

/** The names the commands use for what is not a column of the file. */
export const TEAM = 'team';
export const PLAYER = 'player';

const keyOfFilter = (f: FilterSpec) => (f.kind === 'teams' ? TEAM : f.kind === 'persons' ? PLAYER : filterSlot(f));
const infos = new WeakMap<Dataset, DataInfo>();

function columnsOf(ds: Dataset): ColumnInfo[] {
  const out: ColumnInfo[] = [];
  if (ds.teamId) out.push({ name: TEAM, kind: 'category', values: ds.teamLabels });
  if (ds.personId) out.push({ name: PLAYER, kind: 'category', values: ds.personLabels });
  for (const a of ds.attrs) {
    if (out.some((c) => c.name === a.name)) continue;
    out.push(a.kind === 'category' ? { name: a.name, kind: 'category', values: a.categories ?? [] } : { name: a.name, kind: 'number', min: a.min, max: a.max });
  }
  return out;
}

export function dataInfo(ds: Dataset): DataInfo {
  let i = infos.get(ds);
  if (!i) {
    const set = matchesOf(ds);
    const b = ds.bounds;
    i = {
      columns: columnsOf(ds),
      matches: set.via === 'whole' ? [] : set.entries.map((e) => e.id),
      seconds: ds.time ? Math.max(0, ...set.entries.map((e) => e.end - e.start)) : null,
      extent: { minX: b.minX, maxX: b.maxX, minZ: b.minZ, maxZ: b.maxZ },
    };
    infos.set(ds, i);
  }
  return i;
}

/** A text or name inside the comparison's filter language: quoted, so nothing in it can be read as more of the filter. */
export const quoted = (s: string, q: '"' | '`') => q + s.replace(/[\\"`]/g, '\\$&') + q;

/** The versus column a command's column is. */
const versusColumn = (name: string) => (name === PLAYER ? 'person' : name);

export function filterText(column: string, values: readonly string[]): string {
  return values.map((v) => `${quoted(versusColumn(column), '`')} == ${quoted(v, '"')}`).join(' or ');
}

/** Matches that begin within this many seconds of each other begin together. */
const ONE_CLOCK_S = 2;
const COUNTED = ['rows', 'kills', 'deaths', 'players'] as const;
const round3 = (v: number) => Math.round(v * 1000) / 1000;

const hitsOnly = new WeakMap<Dataset, string>();
/**
 * The hits that are half of a share, as a condition: not those of a weapon whose misses nobody writes. A flight
 * recording tells a missile's end either way, but a gun's shells only where they hit.
 */
function* countedHits(d: Dataset): Generator<void, string, void> {
  let text = hitsOnly.get(d);
  if (text === undefined) {
    const ev = d.attrs.find((a) => a.name === CANON.event)!;
    const kindOf = rowReader(ev);
    const [hit, miss] = ['hit', 'miss'].map((k) => ev.categories!.indexOf(k));
    const rows: [number[], number[]] = [[], []];
    for (let r = 0; r < d.count; r++) {
      if (r && r % 65_536 === 0) yield;
      const k = kindOf(r);
      if (k === hit) rows[0].push(r);
      else if (k === miss) rows[1].push(r);
    }
    const arm = weaponColumn(d, rows[0].concat(rows[1]));
    text = '';
    if (arm && rows[1].length) {
      const miss = armsIn(arm, rows[1]);
      const blind = [...armsIn(arm, rows[0])].filter((l) => !miss.has(l));
      // The labels as they are written, spaces around them included.
      text = arm.categories!.filter((c) => blind.includes(c.trim())).map((c) => ` and ${quoted(arm.name, '`')} != ${quoted(c, '"')}`).join('');
    }
    hitsOnly.set(d, text);
  }
  return `countIf(event == "hit"${text})`;
}

function where(v: Volume): { id: string; name: string; x: number; z: number; radius: number } {
  const b = volumeBounds(v);
  const [x, , z] = shapeAnchor(v.shape);
  return { id: v.id, name: v.name, x, z, radius: Math.max(1e-3, b.max[0] - b.min[0], b.max[2] - b.min[2]) / 2 };
}

/** Lines that lead by one measure and are always among those given. */
const LEAD = 3;
/** A share or a ratio of next to nothing leads nothing: at least this part of all shots or kills. */
const ENOUGH = 0.01;

/**
 * The lines given of all: most kills first (hits, then rows, where there are none), and always those that lead by
 * deaths, hits, rows, K/D or share of hits, so "which has the most" has its answer among them. The rest is one line,
 * with what `folded` holds already.
 */
export function leaders(lines: readonly CountRow[], most: number, folded: readonly CountRow[] = []): { lines: CountRow[]; others: CountRow[] } {
  const v = (r: CountRow, k: string) => r.values[k] ?? -1;
  const sum = (k: string) => lines.reduce((n, r) => n + Math.max(0, v(r, k)), 0);
  const by = (k: string, of = lines) => [...of].sort((a, b) => v(b, k) - v(a, k) || v(b, 'rows') - v(a, 'rows'));
  const first = ['kills', 'hits'].find((k) => sum(k) > 0) ?? 'rows';
  const enough = (k: string) => lines.filter((r) => v(r, k) >= Math.max(1, ENOUGH * sum(k)));
  const lead = Math.min(LEAD, Math.max(1, Math.floor(most / 4)));
  const keep = new Set<CountRow>(by(first).slice(0, lead));
  for (const list of [by('deaths'), by('hits'), by('rows'), by('kd', enough('kills')), by('hit_share', enough('shots'))]) for (const r of list.slice(0, lead)) if (keep.size < most) keep.add(r);
  for (const r of by(first)) if (keep.size < most) keep.add(r);
  const rest = [...lines.filter((r) => !keep.has(r)), ...folded];
  const other: CountRow = { label: THE_OTHERS, values: {} };
  // Players can be in several of them: only what adds up is said of them together.
  if (rest.length) for (const k of ['rows', 'kills', 'deaths', 'hits', 'shots']) if (k in rest[0].values) other.values[k] = rest.reduce((n, r) => n + (r.values[k] ?? 0), 0);
  return { lines: by(first).filter((r) => keep.has(r)), others: rest.length ? [other] : [] };
}

/** The filter that keeps some values of a column. */
const specOf = (d: Dataset, column: string, values: string[]): FilterSpec | null =>
  toFilterSpec(d, column === TEAM ? { by: 'team', values } : column === PLAYER ? { by: 'person', values } : { by: 'category', column, values });

export function viewerHost(getEngine: () => Engine | null): Host {
  /** What an area or chart was when it was made: changed since, it is the user's. */
  const madeAs = new Map<string, string>();
  const ds = () => useStore.getState().dataset;
  const data = (): Dataset => {
    const d = ds();
    if (!d) throw new Error('no data');
    return d;
  };
  const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

  async function loadMap(name: string): Promise<boolean> {
    requestLevel(name);
    for (let i = 0; i < 1200; i++) {
      await wait(100);
      const s = useLevelRequest.getState();
      if (s.name !== name || s.status === 'notFound' || s.status === 'idle') return false;
      if (s.status === 'loaded') return true;
      // No panel to take it (the Match tab): the map's part of the window is opened, as "Change map" does.
      if (i === 5 && s.status === 'pending') void import('../ui/docks/homes').then((m) => m.openHomes('map.shown')).catch(() => {});
    }
    return false;
  }

  const host: Host = {
    locked: () => filtersLocked(useSessionStore.getState()),
    data: () => {
      const d = ds();
      return d ? dataInfo(d) : null;
    },
    shown(most) {
      const st = useStore.getState();
      const d = ds();
      if (!d) return null;
      // Without labels the ids are the values themselves: rounds 3 and 7.
      const named = (labels: readonly string[] | undefined, allowed: readonly number[]) => ({
        values: allowed.slice(0, most).map((i) => (labels ? (labels[i] ?? '') : i)),
        ...(allowed.length > most ? { and_more: allowed.length - most } : {}),
      });
      const set = matchesOf(d);
      const picked = set.entries.length > 1 ? pickedMatches(set, st.filters, st.team.session) : null;
      return {
        filters: st.filters.map((f) =>
          f.kind === 'range'
            ? { column: f.column, min: f.min, max: f.max }
            : f.kind === 'teams'
              ? { column: TEAM, ...named(d.teamLabels, f.allowed) }
              : f.kind === 'persons'
                ? { column: PLAYER, ...named(d.personLabels, f.allowed) }
                : { column: f.column, ...named(d.attrs.find((a) => a.name === f.column)?.categories, f.allowed) },
        ),
        match: picked && picked.length < set.entries.length ? picked.slice(0, most).map((i) => set.entries.find((e) => e.index === i)?.id ?? '') : 'all',
        time: st.timeline.mode === 'all' ? 'all' : 'part',
        view: Object.entries(MODES).find(([, m]) => m === st.mode)?.[0] ?? 'other',
      } as Json;
    },
    snapshot(slots) {
      const st = useStore.getState();
      const engine = getEngine();
      const out: Shot = {};
      for (const s of slots) {
        if (s === 'time') {
          const { seekNonce: _n, playing: _p, ...tl } = st.timeline;
          out.time = { ...tl, playhead: engine?.live.playhead ?? tl.playhead };
        } else if (s === 'match') out.match = st.team.session;
        else if (s === 'mode') out.mode = st.mode;
        else if (s === 'camera') out.camera = engine ? { ...structuredClone(engine.cameraPose()), projection: st.camera.projection, orthoHeight: engine.camera.orthoHeight } : null;
        else if (s === 'filters') for (const f of st.filters) out[`filter:${keyOfFilter(f)}`] = f;
        else if (s === 'compare') {
          const { open, region, volMode, volOff, groups, ref } = useVersus.getState();
          out.compare = { open, region, volMode, volOff, groups, ref };
        } else if (s === 'finding') {
          const { report, key, selected, before, beforeView } = useInsights.getState();
          out.finding = { report, key, selected, before, beforeView };
        } else if (s === 'corner') {
          const { selected, replay } = useRaceStore.getState();
          out.corner = { selected, playing: replay.playing };
        } else if (s === 'map') out.map = st.level?.name ?? null;
      }
      return out;
    },
    async restore(shot) {
      const st = useStore.getState();
      const engine = getEngine();
      if ('finding' in shot) {
        const { clearHighlight } = await import('../insights/highlight');
        clearHighlight(() => engine?.invalidate(2));
        useInsights.getState().set(shot.finding as Record<string, never>);
      }
      if ('mode' in shot && st.mode !== shot.mode) st.setMode(shot.mode as ViewMode);
      const filters = Object.keys(shot).filter((k) => k.startsWith('filter:'));
      if (filters.length) {
        const rest = useStore.getState().filters.filter((f) => !filters.includes(`filter:${keyOfFilter(f)}`));
        useStore.getState().setFilters([...rest, ...filters.map((k) => shot[k] as FilterSpec | undefined).filter((f): f is FilterSpec => !!f)]);
      }
      if ('match' in shot) useStore.getState().patchTeam({ session: shot.match as number });
      if ('time' in shot) {
        const { playhead, ...tl } = shot.time as Record<string, never> & { playhead: number };
        useStore.getState().patchTimeline(tl);
        useStore.getState().seek(playhead);
      }
      if ('corner' in shot && shot.corner) {
        const { selected, playing } = shot.corner as { selected: number | null; playing: boolean };
        useRaceStore.getState().select(selected);
        useRaceStore.getState().patchReplay({ playing });
      }
      if ('compare' in shot) useVersus.getState().set(shot.compare as Record<string, never>);
      if ('camera' in shot && shot.camera && engine) {
        const c = shot.camera as { position: { x: number; y: number; z: number }; forward: { x: number; y: number; z: number }; projection: 'perspective' | 'orthographic'; orthoHeight: number };
        const place = () => {
          if (engine.camera.projection !== c.projection) engine.setProjection(c.projection);
          engine.setCameraPose(c.position, c.forward);
          if (c.projection === 'orthographic') engine.camera.orthoHeight = c.orthoHeight;
          engine.invalidate(3);
        };
        place();
        // A mode just switched frames the data on its next frame: once more after it.
        if ('mode' in shot && typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(place));
      }
      if ('map' in shot) {
        if (typeof shot.map === 'string') await loadMap(shot.map);
        else unloadLevel();
      }
    },
    unmake(m) {
      const was = madeAs.get(m.id);
      madeAs.delete(m.id);
      if (m.kind === 'area') {
        const v = useVolumeStore.getState().volumes.find((x) => x.id === m.id);
        if (!v) return true;
        // A chart the user stood at it, or another shape: theirs now.
        if (JSON.stringify([v.name, v.shape]) !== was || useSignStore.getState().signs.some((s) => s.volumeId === m.id)) return false;
        useVolumeStore.getState().remove(m.id);
        return true;
      }
      const s = useSignStore.getState().signs.find((x) => x.id === m.id);
      if (!s) return true;
      if (JSON.stringify(s.spec) !== was) return false;
      useSignStore.getState().remove(m.id);
      return true;
    },

    maps: () => levelsOf(),
    loadMap,
    pickMatch: (index) => void pickMatches(data(), index === null ? null : [matchesOf(data()).entries[index].index]),
    oneMatch() {
      const d = data();
      const set = matchesOf(d);
      const st = useStore.getState();
      return set.entries.length <= 1 || pickedMatches(set, st.filters, st.team.session)?.length === 1;
    },
    oneClock() {
      const starts = matchesOf(data()).entries.map((e) => e.start);
      return Math.max(...starts) - Math.min(...starts) <= ONE_CLOCK_S;
    },
    picksForCounts: () => matchesOf(data()).via !== 'session' || useStore.getState().mode === 'team',
    seek(seconds, to) {
      const d = data();
      const set = matchesOf(d);
      const st = useStore.getState();
      const picked = set.entries.length <= 1 ? set.entries[0]?.index : pickedMatches(set, st.filters, st.team.session)?.[0];
      const start = set.entries.find((e) => e.index === picked)?.start ?? d.timeRange[0];
      if (to !== undefined && st.mode !== 'team') st.patchTimeline({ mode: 'play', window: 'fixed', span: [start + seconds, start + to] });
      st.seek(start + (to !== undefined && st.mode !== 'team' ? to : seconds));
    },
    setMode: (mode) => useStore.getState().setMode(mode as ViewMode),
    setFilter(column, v: FilterValue) {
      const d = data();
      const spec: FilterSpec | null = 'min' in v ? { kind: 'range', column, min: v.min, max: v.max } : specOf(d, column, v.values);
      if (!spec) return;
      const st = useStore.getState();
      st.setFilters([...st.filters.filter((f) => keyOfFilter(f) !== keyOfFilter(spec)), spec]);
    },
    clearFilters(column) {
      const st = useStore.getState();
      st.setFilters(column === null ? [] : st.filters.filter((f) => (f.kind === 'teams' ? TEAM : f.kind === 'persons' ? PLAYER : f.column) !== column));
    },
    cameraAll: () => getEngine()?.frameDataset(),
    cameraPreset: (name) => getEngine()?.applyPreset(name),
    cameraTo(x, z, radius) {
      const b = data().bounds;
      getEngine()?.frameAround(x, (b.minY + b.maxY) / 2, z, radius);
    },
    areas: () => useVolumeStore.getState().volumes.map(where),
    addArea(name, x, z, radius) {
      const b = data().bounds;
      const pad = Math.max(1, (b.maxY - b.minY) * 0.05);
      const v = useVolumeStore.getState().add({ kind: 'cylinder', x, z, radius, floor: b.minY - pad, ceil: b.maxY + pad }, name);
      madeAs.set(v.id, JSON.stringify([v.name, v.shape]));
      return v.id;
    },
    addChart(areaId, by) {
      const s = useSignStore.getState().add(areaId, { kind: 'bar', group: by === TEAM ? 'team' : by === PLAYER ? 'person' : `col:${by}` });
      madeAs.set(s.id, JSON.stringify(s.spec));
      return s.id;
    },
    compare(sides: CompareSide[], areaNames) {
      const vs = useVolumeStore.getState().volumes;
      useVersus
        .getState()
        .set({
          open: true,
          groups: sides.map((s, i) => ({ id: `cmd${i}`, label: s.label, filter: s.column ? filterText(s.column, s.values ?? []) : '' })),
          ref: 0,
          ...(areaNames.length ? { region: 'volumes' as const, volMode: 'separate' as const, volOff: vs.filter((v) => !areaNames.includes(v.name)).map((v) => v.id) } : { region: 'all' as const }),
        });
    },
    places(of, most, where) {
      const d = data();
      const st = useStore.getState();
      const spec = where && specOf(d, where.column, where.values);
      const filters = spec ? [...st.filters, spec] : st.filters;
      return inFrames(placesSteps(d, currentScope({ ...st, filters }, getEngine()?.live.playhead ?? st.timeline.playhead), of, most), true);
    },
    async count(q, signal) {
      const d = data();
      const st = useStore.getState();
      const area = q.area === undefined ? undefined : useVolumeStore.getState().volumes.find((v) => v.name === q.area);
      // Hits and shots where the data writes the misses too: of hits alone nobody knows out of how many.
      const kinds = d.attrs.find((a) => a.name === CANON.event)?.categories;
      const shots = !!kinds?.includes('hit') && kinds.includes('miss');
      const metrics = builtinMetrics(d).filter((m) => (COUNTED as readonly string[]).includes(m.id) || (shots && (m.id === 'ev:hit' || m.id === 'ev:miss')));
      const half = metrics.find((m) => m.id === 'ev:hit');
      if (shots && half) metrics.push({ ...half, id: 'hit:told', expr: await inFrames(countedHits(d), true) });
      const p = prepare(
        d,
        {
          region: area ? { mode: 'union', volumes: [area] } : { mode: 'all', volumes: [] },
          groups: [{ label: '', filter: q.where ? filterText(q.where.column, q.where.values) : '' }],
          // Every name: which lines are the answer is not known by their rows (`leaders`).
          split: q.by ? { column: versusColumn(q.by), top: Infinity } : null,
          dim: null,
          metrics,
          ref: 0,
        },
        currentScope(st, getEngine()?.live.playhead ?? st.timeline.playhead),
      );
      const bad = p.groupErrors.find((e) => e);
      if (bad) throw bad;
      const r = await runVersus(d, p, { signal });
      // Rows with nothing written in the column are said as that, and never lead the list.
      const [total, named, bare, folded]: CountRow[][] = [[], [], [], []];
      r.rows.forEach((row, i) => {
        if (row.g !== 0) return;
        const values: Record<string, number | null> = {};
        p.metrics.forEach((m, k) => {
          const v = r.metrics[k].values[i];
          values[m.id] = Number.isFinite(v) ? round3(v) : null;
        });
        // As anybody would work them out from the two counts beside them.
        if (values.kills !== undefined && values.deaths !== undefined) values.kd = values.deaths ? round3((values.kills ?? 0) / values.deaths) : null;
        if (shots) {
          const [all, hit, miss] = [values['ev:hit'] ?? 0, values['hit:told'] ?? 0, values['ev:miss'] ?? 0];
          for (const k of ['ev:hit', 'hit:told', 'ev:miss']) delete values[k];
          const of = hit + miss;
          // Only hits whose misses nobody writes: how many hit, and nothing of how many were fired.
          Object.assign(values, of || !all ? { hits: hit, shots: of, hit_share: of ? round3(hit / of) : null } : { hits: all, shots: null, hit_share: null });
        }
        if (row.s === -1) total.push({ label: 'total', values });
        else if (row.s === -2) folded.push({ label: THE_OTHERS, values });
        else if (row.split) named.push({ label: row.split, values });
        else bare.push({ label: `${NO_VALUE}${q.by ?? ''}`, values });
      });
      const { lines, others } = leaders(named, q.most, folded);
      return [...total, ...lines, ...bare, ...others];
    },
    async findStandouts(signal) {
      if (signal?.aborted) return null;
      const stop = () => cancelSearch();
      signal?.addEventListener('abort', stop, { once: true });
      try {
        return (await startSearch()) ? host.findings() : null;
      } finally {
        signal?.removeEventListener('abort', stop);
      }
    },
    findings() {
      const r = useInsights.getState().report;
      // How a named person played is for the user's eyes only. Those findings stand at the end, so the numbers hold.
      return (r ? withoutPersonal(r).insights : []).map((i, n) => ({ number: n + 1, text: insightText(i, r!.dataset.exposure === 'samples'), kind: i.kind, confidence: i.confidence.level }));
    },
    showFinding(n) {
      const i = useInsights.getState().report?.insights[n - 1];
      if (i) pickInsight(i, getEngine());
      return !!i;
    },
    laps() {
      const { laps, analysis, focusId } = useRaceStore.getState();
      if (!laps.length) return null;
      const name = (id: string | null | undefined) => (id ? (analysis?.names.get(id) ?? null) : null);
      return {
        laps: laps.map((l) => ({ name: name(l.id) ?? l.label, seconds: Math.round(l.seconds * 1000) / 1000 })),
        shown: name(focusId),
        reference: name(analysis?.alignment.reference.id),
      };
    },
    corners(lap) {
      const { laps, analysis: a } = useRaceStore.getState();
      const id = laps[lap]?.id;
      if (!a || !id) return [];
      const step = a.alignment.grid[1] - a.alignment.grid[0];
      return (a.results.get(id) ?? []).flatMap((r, k): CornerInfo[] => {
        const mine = a.metrics.get(id)?.[k];
        const other = a.metrics.get(r.againstId)?.[k];
        const seg = a.segments[k];
        const f = a.findings.find((x) => x.lapId === id && x.corner === seg.corner);
        if (!mine || !other || !Number.isFinite(r.net) || !Number.isFinite(mine.minSpeed) || !Number.isFinite(other.minSpeed)) return [];
        return [
          {
            label: seg.label, corner: seg.corner, against: a.names.get(r.againstId) ?? '', lost: r.net,
            brakesLater: mine.brakeOn >= 0 && other.brakeOn >= 0 ? (mine.brakeOn - other.brakeOn) * step : null,
            slowest: mine.minSpeed * 3.6, otherSlowest: other.minSpeed * 3.6,
            why: f?.what ?? f?.title ?? '', advice: f?.tip ?? '',
          },
        ];
      });
    },
    async showCorner(n) {
      const { analysis: a, focusId } = useRaceStore.getState();
      const seg = a?.segments.filter((x) => x.corner <= n).pop();
      if (!a || !seg || !a.corners.some((c) => c.number === n)) return false;
      const { showCorner, showFinding } = await import('../ui/race/actions');
      const i = a.findings.findIndex((f) => f.lapId === focusId && f.corner === seg.corner);
      if (i >= 0) showFinding(i, getEngine());
      else showCorner(n, getEngine());
      return true;
    },
  };
  return host;
}

export type { Json, Slot };
