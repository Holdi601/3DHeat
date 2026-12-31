/**
 * The volumes the user has drawn, what is selected and being drawn, how they
 * filter the views, and an undo history.
 *
 * Saved in localStorage: per map where the load says which map it is on
 * (`forMap`), so the next match there has the same areas, else per dataset. The
 * history holds whole volume lists - they are a handful of small objects, so a
 * copy per edit is simpler and safer than inverse operations.
 */

import { create } from 'zustand';
import { t } from '../i18n';
import { useStore } from '../state/store';
import { ownDocs, ownOf, ownRead } from '../state/sharedDocs';
import { useRaceStore } from '../state/raceStore';
import type { Dataset } from '../state/types';
import { mirroredGame, turnBounds } from '../data/frames';
import { turnedVolume } from '../data/keptPlaces';
import { Glides } from './glide';
import { newVolumeId, VOLUME_COLORS, type Volume, type VolumeFilter, type VolumeShape } from './volume';

export type DrawKind = 'box' | 'ngon' | 'polygon' | 'sphere' | 'cylinder';

/** How the statistics are laid out: the selected volume, or every volume side by side. */
export type StatsLayout = 'selected' | 'compare';

const HISTORY_LIMIT = 100;

export interface VolumeState {
  /** Which dataset the volumes belong to, or null before any is loaded. */
  datasetKey: string | null;
  /** The map they are kept for, or null: then for the dataset alone. */
  mapKey: string | null;
  volumes: Volume[];
  selected: string | null;
  filter: VolumeFilter;
  /** The tool armed: the next drag on the ground draws this shape. */
  drawing: DrawKind | null;
  /** Corners of the n-gon tool. */
  ngonSides: number;
  statsLayout: StatsLayout;
  /** Bumped to ask the Volumes panel to open and scroll into view. */
  focusNonce: number;
  past: Volume[][];
  future: Volume[][];

  add: (shape: VolumeShape, name?: string) => Volume;
  /** Add an imported list; history-recorded. */
  addMany: (volumes: Volume[]) => void;
  /** Replace a volume's fields. `record` false for the frames of a drag (see `checkpoint`). */
  update: (id: string, patch: Partial<Omit<Volume, 'id'>>, record?: boolean) => void;
  remove: (id: string) => void;
  clear: () => void;
  duplicate: (id: string, shape?: VolumeShape) => Volume | null;
  select: (id: string | null) => void;
  setFilter: (f: VolumeFilter) => void;
  startDraw: (kind: DrawKind) => void;
  cancelDraw: () => void;
  setNgonSides: (n: number) => void;
  setStatsLayout: (l: StatsLayout) => void;
  /** Record the current list before a drag, so the whole drag undoes as one step. */
  checkpoint: () => void;
  undo: () => void;
  redo: () => void;
  /** Switch to another dataset's saved volumes (`mirrored`: the key it had in mirror image, `mirroredKey`). */
  loadFor: (key: string | null, mirrored?: string) => void;
  /** The load is on this map: its areas come, and the list is the map's from now on. */
  forMap: (map: string) => void;
}

const STORAGE_PREFIX = '3dheat.volumes.';
const MAP_PREFIX = '3dheat.areas.map.';

/** A map's name in the store: the same map under another game is another place. */
export const areaMapKey = (game: string | null, map: string): string => `${(game ?? '').toLowerCase()}|${map.trim().toLowerCase()}`;

/** A key naming a dataset across reloads: its name, size and extent - nothing that changes with settings. */
export function datasetKey(d: Dataset): string {
  const b = d.bounds;
  const r = (v: number) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : 0);
  return `${d.name}|${d.count}|${r(b.minX)},${r(b.minY)},${r(b.minZ)},${r(b.maxX)},${r(b.maxY)},${r(b.maxZ)}`;
}

/** The key the same dataset had while its game's world was drawn in mirror image (`data/frames.ts`); undefined for any other game's. */
export function mirroredKey(d: Dataset): string | undefined {
  return mirroredGame(d.axes?.game) ? datasetKey({ ...d, bounds: turnBounds(d.bounds) }) : undefined;
}

/** Text kept under `prefix` for a dataset: under its key, else what was kept under the one it had in mirror image, which `turn` puts right and which moves over. */
export function readKept(prefix: string, key: string, mirrored: string | undefined, turn: (text: string) => string): string | null {
  const raw = localStorage.getItem(prefix + key);
  if (raw || !mirrored || mirrored === key) return raw;
  const old = localStorage.getItem(prefix + mirrored);
  if (!old) return null;
  const text = turn(old);
  localStorage.setItem(prefix + key, text);
  localStorage.removeItem(prefix + mirrored);
  return text;
}

const isVolume = (x: Volume) => !!x && typeof x.id === 'string' && !!x.shape;

/** The volumes of a dataset as they were kept, turned. */
function turnKept(text: string): string {
  const v = JSON.parse(text) as { volumes?: Volume[] };
  return JSON.stringify({ ...v, volumes: Array.isArray(v.volumes) ? v.volumes.filter(isVolume).map(turnedVolume) : [] });
}

function readSaved(key: string, mirrored?: string): { volumes: Volume[]; filter: VolumeFilter } {
  try {
    const raw = readKept(STORAGE_PREFIX, key, mirrored, turnKept);
    if (!raw) return { volumes: [], filter: 'off' };
    const v = JSON.parse(raw) as { volumes?: unknown; filter?: unknown };
    const volumes = Array.isArray(v.volumes) ? (v.volumes as Volume[]).filter(isVolume) : [];
    const filter = v.filter === 'inside' || v.filter === 'outside' ? v.filter : 'off';
    return { volumes, filter };
  } catch {
    return { volumes: [], filter: 'off' };
  }
}

function readMap(map: string): Volume[] {
  try {
    const v = JSON.parse(localStorage.getItem(MAP_PREFIX + map) ?? '{}') as { volumes?: unknown };
    return Array.isArray(v.volumes) ? (v.volumes as Volume[]).filter(isVolume) : [];
  } catch {
    return [];
  }
}

function save(key: string | null, map: string | null, volumes: Volume[], filter: VolumeFilter): void {
  if (!key) return;
  try {
    if (map) {
      if (volumes.length === 0) localStorage.removeItem(MAP_PREFIX + map);
      else localStorage.setItem(MAP_PREFIX + map, JSON.stringify({ volumes }));
      // The list is the map's; what is the dataset's own is only how it filters.
      volumes = [];
    }
    if (volumes.length === 0 && (!map || filter === 'off')) localStorage.removeItem(STORAGE_PREFIX + key);
    else localStorage.setItem(STORAGE_PREFIX + key, JSON.stringify({ volumes, filter }));
  } catch {
    // Private windows and full storage: the volumes last this session.
  }
}

/** The first "Area n" name not taken. */
function nextName(volumes: Volume[], base = t('docks.rail.area')): string {
  const taken = new Set(volumes.map((v) => v.name));
  for (let i = volumes.length + 1; ; i++) {
    const n = `${base} ${i}`;
    if (!taken.has(n)) return n;
  }
}

export const useVolumeStore = create<VolumeState>((set, get) => {
  /** Apply a new list, recording the old one in the history. */
  const commit = (volumes: Volume[], extra: Partial<VolumeState> = {}) => {
    const s = get();
    set({
      volumes,
      past: [...s.past, s.volumes].slice(-HISTORY_LIMIT),
      future: [],
      ...extra,
    });
  };
  return {
    datasetKey: null,
    mapKey: null,
    volumes: [],
    selected: null,
    filter: 'off',
    drawing: null,
    ngonSides: 8,
    statsLayout: 'selected',
    focusNonce: 0,
    past: [],
    future: [],

    add: (shape, name) => {
      const s = get();
      const v: Volume = {
        id: newVolumeId(),
        name: name ?? nextName(s.volumes),
        color: VOLUME_COLORS[s.volumes.length % VOLUME_COLORS.length],
        visible: true,
        op: 'include',
        shape,
      };
      commit([...s.volumes, v], { selected: v.id });
      return v;
    },
    addMany: (list) => {
      if (list.length === 0) return;
      commit([...get().volumes, ...list], { selected: list[list.length - 1].id });
    },
    update: (id, patch, record = true) => {
      volumeGlides.stop(id);
      const s = get();
      const volumes = s.volumes.map((v) => (v.id === id ? { ...v, ...patch, id } : v));
      if (record) commit(volumes);
      else set({ volumes });
    },
    remove: (id) => {
      const s = get();
      if (!s.volumes.some((v) => v.id === id)) return;
      commit(
        s.volumes.filter((v) => v.id !== id),
        { selected: s.selected === id ? null : s.selected },
      );
    },
    clear: () => {
      if (get().volumes.length === 0) return;
      commit([], { selected: null });
    },
    duplicate: (id, shape) => {
      const s = get();
      const src = s.volumes.find((v) => v.id === id);
      if (!src) return null;
      const copy: Volume = {
        ...src,
        id: newVolumeId(),
        name: nextName(s.volumes, src.name.replace(/\s+\d+$/, '') || undefined),
        color: VOLUME_COLORS[s.volumes.length % VOLUME_COLORS.length],
        shape: shape ?? src.shape,
      };
      commit([...s.volumes, copy], { selected: copy.id });
      return copy;
    },
    select: (id) => set({ selected: id }),
    setFilter: (filter) => set({ filter }),
    startDraw: (kind) => set((s) => ({ drawing: kind, selected: null, focusNonce: s.focusNonce + 1 })),
    cancelDraw: () => set({ drawing: null }),
    setNgonSides: (n) => set({ ngonSides: Math.max(3, Math.min(64, Math.round(n))) }),
    setStatsLayout: (statsLayout) => set({ statsLayout }),
    checkpoint: () => {
      const s = get();
      set({ past: [...s.past, s.volumes].slice(-HISTORY_LIMIT), future: [] });
    },
    undo: () => {
      const s = get();
      const prev = s.past[s.past.length - 1];
      if (!prev) return;
      set({
        volumes: prev,
        past: s.past.slice(0, -1),
        future: [s.volumes, ...s.future].slice(0, HISTORY_LIMIT),
        selected: prev.some((v) => v.id === s.selected) ? s.selected : null,
      });
    },
    redo: () => {
      const s = get();
      const next = s.future[0];
      if (!next) return;
      set({
        volumes: next,
        past: [...s.past, s.volumes].slice(-HISTORY_LIMIT),
        future: s.future.slice(1),
        selected: next.some((v) => v.id === s.selected) ? s.selected : null,
      });
    },
    loadFor: (key, mirrored) => {
      if (key === get().datasetKey) return;
      const saved = key ? readSaved(key, mirrored) : { volumes: [], filter: 'off' as VolumeFilter };
      const { volumes } = ownRead('volumes', { volumes: saved.volumes }, { volumes: get().volumes });
      set({ datasetKey: key, mapKey: null, volumes, filter: ownDocs() ? get().filter : saved.filter, selected: null, drawing: null, past: [], future: [] });
    },
    forMap: (map) => {
      const s = get();
      if (!s.datasetKey || s.mapKey === map) return;
      const there = readMap(map);
      const ids = new Set(there.map((v) => v.id));
      // Drawn on this data before its map was known: they join the map's, and undoing one takes none of the map's.
      const joined = (list: Volume[]) => [...there, ...list.filter((v) => !ids.has(v.id))];
      const now = { volumes: s.volumes };
      const { volumes } = ownRead('volumes', { volumes: joined(ownOf('volumes', now).volumes) }, now);
      set({ mapKey: map, volumes, ...(ownDocs() ? {} : { past: s.past.map(joined), future: s.future.map(joined) }) });
    },
  };
});

// Saved whenever the list or the filter changes, under the dataset they belong to.
let saveTimer: ReturnType<typeof setTimeout> | null = null;
useVolumeStore.subscribe((s, prev) => {
  if (s.volumes === prev.volumes && s.filter === prev.filter && s.mapKey === prev.mapKey) return;
  if (s.datasetKey !== prev.datasetKey) return;
  // In someone else's session the list is theirs: what is kept here is not touched.
  if (ownDocs()) return;
  if (saveTimer) clearTimeout(saveTimer);
  const { datasetKey: key, mapKey, volumes, filter } = s;
  saveTimer = setTimeout(() => save(key, mapKey, volumes, filter), 300);
});

// Each dataset brings its own volumes.
useStore.subscribe((s, prev) => {
  if (s.dataset === prev.dataset) return;
  useVolumeStore.getState().loadFor(s.dataset ? datasetKey(s.dataset) : null, s.dataset ? mirroredKey(s.dataset) : undefined);
});
{
  const d = useStore.getState().dataset;
  if (d) useVolumeStore.getState().loadFor(datasetKey(d), mirroredKey(d));
}

/**
 * Arm a drawing tool from anywhere, and go where it can be used: the vehicle
 * heatmap's view shows a vehicle, not the level, so it switches to the match
 * tab (whose data the hit analysis reads); the race and tactics tabs go to the
 * heatmap.
 */
export function drawFrom(kind: DrawKind): void {
  const race = useRaceStore.getState();
  if (race.tab === 'vehicle') race.setTab('match');
  else if (race.tab === 'race' || race.tab === 'plan') race.setTab('heat');
  useVolumeStore.getState().startDraw(kind);
}

/** The selected volume, or null. */
export function selectedVolume(s: Pick<VolumeState, 'volumes' | 'selected'>): Volume | null {
  return s.volumes.find((v) => v.id === s.selected) ?? null;
}

/** The areas someone else in the session moved, on their way to where they are now (`glide.ts`). */
export const volumeGlides = new Glides<VolumeShape>();

/** The areas as they are drawn now: those someone else moves gliding, not hopping. The store's own list when none is. */
export function shownVolumes(): Volume[] {
  const { volumes } = useVolumeStore.getState();
  if (!volumeGlides.moving()) return volumes;
  return volumes.map((v) => (volumeGlides.moving(v.id) ? { ...v, shape: volumeGlides.shown(v.id, v.shape) } : v));
}
