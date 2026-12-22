/**
 * Runs the ground check (`groundFit.ts`) whenever a recording and a 3D level
 * are both loaded: each match's ground units measured against the level, a
 * match off by one height lifted onto it, and the result kept for the
 * dataset panel to say. Worked out in slices of a few milliseconds between
 * frames; the moved heights go in as a copy of the dataset, the way a load
 * would put them. While the check runs, the dataset's heights are said to be
 * settling (`settleHeights`): work that reads them waits for the result.
 */

import { unitsPerMetreOf } from './worldUnits';
import { create } from 'zustand';
import type { Dataset } from '../state/types';
import type { Level } from '../render/level';
import { isOverlay } from '../match/overlay';
import { deriveHeights, settleHeights } from '../state/lineage';
import { inFrames } from './slices';
import { t, num } from '../i18n';
import { toast } from '../ui/shell/kit';
import {
  fixedHeightsSteps,
  fixesOf,
  groundChecksSteps,
  groundedHeightsSteps,
  groundPersons,
  heightGridSteps,
  heightlessSessionsSteps,
  snappedHeightsSteps,
  surfaceGridSteps,
  type GroundCheck,
  type GroundedSession,
  type GroundFix,
  type GroundSnap,
} from './groundFit';

interface GroundFitState {
  /** The dataset the checks are of, and the level they were made on. */
  dataset: Dataset | null;
  level: Level | null;
  checks: GroundCheck[];
  /** The matches moved onto the level, on the dataset shown (carried over from the one they were measured on). */
  fixes: GroundFix[];
  /** Ground units' rows put on the level's drawn ground, on the dataset shown; null when none were. */
  snap?: GroundSnap | null;
  /** Sessions recorded without heights whose units were put on the level's ground, on the dataset shown. */
  grounded: GroundedSession[];
}

export const useGroundFit = create<GroundFitState>(() => ({ dataset: null, level: null, checks: [], fixes: [], grounded: [] }));

/** Datasets made here with moved heights: checked again, never moved again. */
const madeHere = new WeakMap<Dataset, GroundFix[]>();
/** Datasets made here with their sessions recorded without heights put on the ground, and which those were. */
const groundedHere = new WeakMap<Dataset, GroundedSession[]>();
const groundedOf = (d: Dataset | null) => (d ? (groundedHere.get(d) ?? []) : []);

interface Host {
  getState: () => { dataset: Dataset | null; level: Level | null };
  setState: (p: { dataset: Dataset }) => void;
  subscribe: (fn: () => void) => () => void;
}

/** Data units a metre (`replayData.unitsPerMetre`, without its imports). */
function perMetre(d: Dataset): number {
  return unitsPerMetreOf(d);
}

/**
 * Runs `g` a slice a frame in what the frame's budget leaves (`inFrames`); resolves with its value, or null once
 * `stale()` says the work is no longer wanted.
 */
function sliced<T>(g: Generator<void, T, void>, stale: () => boolean): Promise<T | null> {
  return inFrames(
    (function* (): Generator<void, T | null, void> {
      for (;;) {
        if (stale()) return null;
        const r = g.next();
        if (r.done) return r.value;
        yield;
      }
    })(),
  );
}

/** Rows a step of `heightRangeSteps` goes through: well under a millisecond. */
export const RANGE_STEP = 1 << 17;

/**
 * The lowest and highest of `py`, a step every `RANGE_STEP` rows: gone through in one go, 18M rows held a frame
 * 31 ms when the ground fit handed its heights over.
 */
export function* heightRangeSteps(py: ArrayLike<number>): Generator<void, [number, number], void> {
  let minY = Infinity;
  let maxY = -Infinity;
  for (let from = 0; from < py.length; from += RANGE_STEP) {
    const to = Math.min(py.length, from + RANGE_STEP);
    for (let i = from; i < to; i++) {
      const y = py[i];
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    if (to < py.length) yield;
  }
  return [minY, maxY];
}

/** Follows the store: once, at startup. */
export function installGroundFit(store: Host): () => void {
  let job = 0;
  let seen: [Dataset | null, Level | null] = [null, null];
  const run = async (d: Dataset, level: Level) => {
    const id = ++job;
    const stale = () => id !== job;
    const k = perMetre(d);
    const b = d.bounds;
    const pad = 50 * k;
    // A recording without heights (every row of a session at one height) first: all its units onto the ground as
    // drawn. The dataset that makes is checked again as any other, its sessions no longer at one height.
    if (level.kind === 'model' && d.count && !groundedHere.has(d)) {
      const flat = await sliced(heightlessSessionsSteps(d), stale);
      if (!flat) return;
      if (flat.length) {
        const area = { minX: b.minX - pad, maxX: b.maxX + pad, minZ: b.minZ - pad, maxZ: b.maxZ + pad };
        const surface = level.terrain ? await level.terrain.heightGrid(area, k) : await sliced(surfaceGridSteps(level.vertices, level.indices, area, k), stale);
        if (stale()) return;
        const done = surface ? await sliced(groundedHeightsSteps(d, surface, flat), stale) : null;
        if (stale()) return;
        const range = done ? await sliced(heightRangeSteps(done.py), stale) : null;
        if (done && range && store.getState().dataset === d) {
          const [minY, maxY] = range;
          const bounds = { ...d.bounds, minY: Math.min(d.bounds.minY, minY), maxY: Math.max(d.bounds.maxY, maxY) };
          const next: Dataset = { ...d, py: done.py, pyTrue: d.pyTrue ?? d.py, bounds };
          groundedHere.set(next, done.grounded);
          madeHere.set(next, madeHere.get(d) ?? []);
          deriveHeights(next, d);
          useGroundFit.setState({ dataset: next, level, checks: [], fixes: madeHere.get(d) ?? [], grounded: done.grounded });
          store.setState({ dataset: next });
          toast(
            done.grounded.length === 1
              ? t('heat.groundFit.groundedToastOne', { match: done.grounded[0].label || '-' })
              : t('heat.groundFit.groundedToastMany', { n: done.grounded.length }),
            'info',
            6000,
          );
          return;
        }
      }
    }
    const ground = groundPersons(d);
    if (!ground || level.kind !== 'model' || !d.count) {
      useGroundFit.setState({ dataset: d, level, checks: [], fixes: madeHere.get(d) ?? [], grounded: groundedOf(d) });
      return;
    }
    const area = { minX: b.minX - pad, maxX: b.maxX + pad, minZ: b.minZ - pad, maxZ: b.maxZ + pad };
    // A tiled terrain's heights straight from its samples (src/world/terrainStream.ts).
    const grid = level.terrain ? await level.terrain.heightGrid(area, 2 * k) : await sliced(heightGridSteps(level.vertices, level.indices, area, 2 * k), stale);
    if (stale()) return;
    if (!grid) return;
    const checks = await sliced(groundChecksSteps(d, grid, k, ground), stale);
    if (!checks) return;
    const earlier = madeHere.get(d);
    const fixes = earlier ? [] : fixesOf(checks);
    useGroundFit.setState({ dataset: d, level, checks, fixes: earlier ?? [], grounded: groundedOf(d) });
    const fixed = fixes.length ? await sliced(fixedHeightsSteps(d, fixes, k, ground), stale) : null;
    if (fixes.length && !fixed) return;
    // Then each ground unit on the ground as drawn, where it is within a few metres of it (`snappedHeightsSteps`).
    const surface = level.terrain ? await level.terrain.heightGrid(area, k) : await sliced(surfaceGridSteps(level.vertices, level.indices, area, k), stale);
    if (stale()) return;
    const snapped = surface ? await sliced(snappedHeightsSteps(fixed ? { ...d, py: fixed } : d, surface, k, ground), stale) : null;
    if (stale()) return;
    if (snapped) useGroundFit.setState({ snap: snapped.snap });
    const py = snapped?.py ?? fixed;
    if (!py || store.getState().dataset !== d) return;
    const range = await sliced(heightRangeSteps(py), stale);
    if (!range || store.getState().dataset !== d) return;
    const [minY, maxY] = range;
    // The heights as recorded (after a match's offset is mended) stay with the data, for what it says of a unit's height.
    const pyTrue = d.pyTrue ?? (snapped ? (fixed ?? d.py) : undefined);
    const next: Dataset = { ...d, py, ...(pyTrue ? { pyTrue } : {}), bounds: { ...d.bounds, minY: Math.min(d.bounds.minY, minY), maxY: Math.max(d.bounds.maxY, maxY) } };
    madeHere.set(next, fixes.length ? fixes : (earlier ?? []));
    if (groundedHere.has(d)) groundedHere.set(next, groundedOf(d));
    deriveHeights(next, d);
    // Its checks are this one's: not made again for the dataset it hands over (the heights it moved are final).
    useGroundFit.setState({ dataset: next, level, checks, fixes: madeHere.get(next)! });
    seen = [next, level];
    store.setState({ dataset: next });
    if (!fixes.length) return;
    toast(
      fixes.length === 1
        ? t('heat.groundFit.toastOne', { match: fixes[0].label || '-', metres: signed(fixes[0].metres) })
        : t('heat.groundFit.toastMany', { n: fixes.length }),
      'info',
      6000,
    );
  };
  const check = () => {
    const s = store.getState();
    if (s.dataset === seen[0] && s.level === seen[1]) return;
    seen = [s.dataset, s.level];
    job++;
    if (!s.dataset || !s.level || isOverlay(s.dataset)) {
      useGroundFit.setState({ dataset: s.dataset, level: s.level, checks: [], fixes: s.dataset ? (madeHere.get(s.dataset) ?? []) : [], grounded: groundedOf(s.dataset) });
      return;
    }
    const d = s.dataset;
    // Said of the new dataset at once, before its check is made: the one before is let go even when the check
    // takes long or never finishes (a match loaded in another's place kept the first one held, CI 2026-12-22).
    useGroundFit.setState({ dataset: d, level: s.level, checks: [], fixes: madeHere.get(d) ?? [], snap: null, grounded: groundedOf(d) });
    settleHeights(d, true);
    void run(d, s.level).finally(() => settleHeights(d, false));
  };
  check();
  return store.subscribe(check);
}

/** Metres with their sign: "+9.8 m". */
export function signed(metres: number): string {
  return t('heat.groundFit.metres', { v: (metres > 0 ? '+' : '') + num(metres, 1) });
}
