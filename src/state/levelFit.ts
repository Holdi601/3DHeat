/**
 * Which way round a level lies that does not say so (`data/frames.ts`), under data of a game whose files were in
 * mirror image and are turned as they load. An older scan of a Forza course, a course cut out by another tool: laps
 * and level lay on each other before, both in mirror image; the laps are turned now, so such a level has to be too.
 *
 * In order: what the file says (its game, its mark); what was chosen for this file before; and the ground itself -
 * the laps lie on the road the right way round (nearly all of their points) and next to it the other way (nearly
 * none). Where that decides nothing, one line with a button asks (`LevelTurnHint`), and the answer is kept.
 *
 * A scan is written in centimetres, laps are in metres: the fit finds that out with it, and the level is put at its
 * true size.
 */

import { create } from 'zustand';
import { standingSteps, type Ground } from '../data/frameCheck';
import { levelGame, mirroredGame, turnBounds, turnMesh, turnPlacements, type MirroredGame } from '../data/frames';
import type { ModelLevel } from '../render/level';
import { changedPlants, PLANT_FLOATS } from '../render/plants';
import { useRaceStore } from './raceStore';
import { sceneGame } from './sceneFrame';
import { useStore } from './store';

/** What is done to a level: its z the other way, and its size times `scale`. */
export interface LevelTurn {
  turn: boolean;
  scale: number;
}

export interface Fit {
  /** What lays the level under the points; null when no way is clearly better. */
  is: LevelTurn | null;
  /** Whether the points lie on the level at all, one way or the other. */
  near: boolean;
}

/** Share of the points on the level's ground from which a way is taken for the right one, and how many times better than any other. */
const ENOUGH = 0.2;
const BETTER = 3;
const POINTS = 2000;

/** Tries the level as it is and turned, in its own units and as centimetres, under the points (world, metres), a step at a time. */
export function* fitSteps(ground: Ground, points: Float32Array): Generator<void, Fit, void> {
  const tried: (LevelTurn & { good: number })[] = [];
  for (const scale of [1, 0.01])
    for (const turn of [false, true]) {
      // The points in the level's own place and units, rather than the level in theirs: it is the smaller by far.
      const p = points.map((v, i) => (i % 3 === 2 && turn ? 0 - v : v) / scale);
      const s = yield* standingSteps(ground, p, { metre: 1 / scale });
      tried.push({ turn, scale, good: s.good });
    }
  tried.sort((a, b) => b.good - a.good);
  const [best, next] = tried;
  const near = points.length >= 150 && best.good >= ENOUGH;
  return { is: near && best.good >= BETTER * next.good ? { turn: best.turn, scale: best.scale } : null, near };
}

/** The level turned and at its size, as a new one: the arrays of the one on screen stay as they are. */
export function turnedLevel(level: ModelLevel, t: LevelTurn, game?: MirroredGame): ModelLevel {
  const vertices = level.vertices.slice();
  const [indices, structureIndices, waterIndices, navIndices] = [level.indices, level.structureIndices, level.waterIndices, level.navIndices].map((a) => (a && t.turn ? a.slice() : a));
  if (t.turn) turnMesh(vertices, indices, structureIndices, waterIndices, navIndices);
  const k = t.scale;
  if (k !== 1) for (let i = 0; i < vertices.length; i += 6) for (let a = 0; a < 3; a++) vertices[i + a] *= k;
  const b = t.turn ? turnBounds(level.bounds) : level.bounds;
  const partBounds = level.partBounds?.slice();
  if (partBounds)
    for (let i = 0; i + 5 < partBounds.length; i += 6) {
      if (t.turn) [partBounds[i + 2], partBounds[i + 5]] = [0 - partBounds[i + 5], 0 - partBounds[i + 2]];
      for (let a = 0; a < 6; a++) partBounds[i + a] *= k;
    }
  // The placed things with it: their shapes turned, their places turned and sized (a shape's size is its placement's).
  const plants =
    level.plants &&
    changedPlants(
      level.plants,
      (rows) => {
        if (t.turn) turnPlacements(rows, PLANT_FLOATS);
        if (k !== 1) for (let i = 0; i < rows.length; i++) rows[i] *= k;
      },
      t.turn ? (s) => turnMesh(s.vertices, s.indices) : undefined,
    );
  if (plants && k !== 1) plants.kinds = plants.kinds.map((q) => (q.lodDistances ? { ...q, lodDistances: q.lodDistances.map((d) => d * k) } : q));
  const r = level.relief;
  const long = (v: number | undefined) => (v === undefined ? undefined : v * k);
  return {
    ...level,
    vertices,
    indices: indices!,
    ...(structureIndices ? { structureIndices } : {}),
    ...(waterIndices ? { waterIndices } : {}),
    ...(navIndices ? { navIndices } : {}),
    ...(partBounds ? { partBounds } : {}),
    ...(plants ? { plants } : {}),
    bounds: { ...b, minX: b.minX * k, maxX: b.maxX * k, minY: b.minY * k, maxY: b.maxY * k, minZ: b.minZ * k, maxZ: b.maxZ * k },
    ...(r ? { relief: { ...r, lowY: long(r.lowY), highY: long(r.highY), contourSpacing: long(r.contourSpacing), elevationRange: long(r.elevationRange) } } : {}),
    ...(game ? { game } : {}),
  };
}

const STORE_KEY = 'heat3d.level.turns';
const KEEP = 200;

/** A file by what of it is in every copy: its name, its size and where it lies. */
export function fileKey(l: Pick<ModelLevel, 'name' | 'vertices' | 'sourceTriangles' | 'bounds'>): string {
  const b = l.bounds;
  return [l.name, l.sourceTriangles, ...[b.minX, b.minZ, b.maxX, b.maxZ].map((v) => Math.round(v * 10) / 10)].join('|');
}

function kept(): Record<string, LevelTurn> {
  try {
    const v = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}') as Record<string, LevelTurn>;
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}
function keep(key: string, t: LevelTurn): void {
  try {
    const { [key]: _, ...rest } = kept();
    localStorage.setItem(STORE_KEY, JSON.stringify(Object.fromEntries([...Object.entries(rest).slice(1 - KEEP), [key, t]])));
  } catch {
    // No storage: asked again next time.
  }
}

interface FitState {
  /** The level that is asked about, or was turned by hand and can be turned back; null: nothing to say. */
  ask: { vertices: Float32Array; from: ModelLevel; by: LevelTurn; game: MirroredGame } | null;
}
export const useLevelFit = create<FitState>(() => ({ ask: null }));

/** The button: turns the level asked about, or turns it back, and keeps that for the file. */
export function turnAsked(): void {
  const { ask } = useLevelFit.getState();
  if (!ask || !showing(ask.vertices)) return;
  const by = { ...ask.by, turn: !ask.by.turn };
  keep(fileKey(ask.from), by);
  show(ask.from, by, ask.game, true);
}

/** Whether these are the vertices of the level on screen: how it looks may have been changed since, which makes another object of it. */
function showing(vertices: Float32Array): boolean {
  const { level } = useStore.getState();
  return level?.kind === 'model' && level.vertices === vertices;
}

function show(from: ModelLevel, by: LevelTurn, game: MirroredGame, hand: boolean): void {
  const now = useStore.getState().level;
  const t = by.turn || by.scale !== 1 ? turnedLevel(from, by, game) : { ...from, game };
  // As it looks now, with the geometry of the other way.
  const level: ModelLevel = now?.kind !== 'model' ? t : { ...now, game, vertices: t.vertices, indices: t.indices, structureIndices: t.structureIndices, waterIndices: t.waterIndices, navIndices: t.navIndices, partBounds: t.partBounds, ...(t.plants ? { plants: t.plants } : {}), bounds: t.bounds, relief: t.relief };
  useLevelFit.setState({ ask: hand ? { vertices: level.vertices, from, by, game } : null });
  useStore.getState().setLevel(level);
}

/** Whether the file leaves open which way round it lies. */
export function saysNothing(l: ModelLevel): boolean {
  return !l.game && l.says !== 'right' && !l.credits?.length && !l.placement && !l.terrain && levelGame(l.name, l.partNames) === null;
}

/** The places of the laps, else of the data, spread over all of them. */
function shownPoints(): Float32Array {
  const laps = useRaceStore.getState().laps.filter((l) => mirroredGame(l.game));
  const out: number[] = [];
  if (laps.length) {
    const step = Math.max(1, Math.floor(laps.reduce((n, l) => n + l.count, 0) / POINTS));
    let k = 0;
    for (const { channels: c, count } of laps)
      for (let i = 0; i < count; i++) if (k++ % step === 0 && Number.isFinite(c.x[i] + c.y[i] + c.z[i])) out.push(c.x[i], c.y[i], c.z[i]);
    return Float32Array.from(out);
  }
  const d = useStore.getState().dataset;
  if (!d) return new Float32Array(0);
  const step = Math.max(1, Math.floor(d.px.length / POINTS));
  for (let i = 0; i < d.px.length; i += step) if (Number.isFinite(d.px[i] + d.py[i] + d.pz[i])) out.push(d.px[i], d.py[i], d.pz[i]);
  return Float32Array.from(out);
}

let running = 0;
/** What was looked at last: the same is not looked at again when only the level's look changes. */
let last: unknown[] = [];

/** Looks at the level on screen, where it leaves open which way round it lies and such a game's data is there. */
export async function fitLevel(): Promise<void> {
  const { level, dataset } = useStore.getState();
  const game = sceneGame();
  const what = [level?.kind === 'model' ? level.vertices : level, dataset, useRaceStore.getState().laps, game];
  if (what.every((w, i) => w === last[i])) return;
  last = what;
  const id = ++running;
  const { ask } = useLevelFit.getState();
  // Turned by hand, and still that level under that game's data: it can be turned back.
  if (ask && ask.game === game && showing(ask.vertices) && ask.vertices !== ask.from.vertices) return;
  useLevelFit.setState({ ask: null });
  if (!level || level.kind !== 'model' || !game || !saysNothing(level)) return;
  const before = kept()[fileKey(level)];
  if (before) return show(level, before, game, true);
  const points = shownPoints();
  if (points.length < 150) return;
  const steps = fitSteps({ vertices: level.vertices, indices: level.indices }, points);
  for (;;) {
    // A few milliseconds at a time, between frames.
    const until = performance.now() + 3;
    let r = steps.next();
    while (!r.done && performance.now() < until) r = steps.next();
    if (r.done) {
      const { is, near } = r.value;
      if (is && (is.turn || is.scale !== 1)) show(level, is, game, false);
      else if (!is && (near || level.says === 'scan')) useLevelFit.setState({ ask: { vertices: level.vertices, from: level, by: { turn: false, scale: 1 }, game } });
      return;
    }
    await new Promise((go) => setTimeout(go, 0));
    if (id !== running) return;
  }
}

let started = false;

/** Watches the level, the data and the laps; called once by the app. */
export function startLevelFit(): void {
  if (started) return;
  started = true;
  useStore.subscribe((s, p) => {
    if (s.level !== p.level || s.dataset !== p.dataset) void fitLevel();
  });
  useRaceStore.subscribe((s, p) => {
    if (s.laps !== p.laps) void fitLevel();
  });
  void fitLevel();
}
