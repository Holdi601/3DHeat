/**
 * Figure meshes put on the GPU ahead of being drawn, a few megabytes a frame.
 *
 * A pack model (`figurepack.ts`) arrives whole from a worker, its full, coarse
 * and far meshes megabytes each; uploaded in the frame a figure first drew it,
 * a recording whose sixty models came in while it played held frames for
 * tenths of a second. Here they wait their turn: the renderer that draws
 * figures (`render/webgpu/figures.ts`) takes a slice of them each frame, and a
 * model's figure is drawn as its stand-in until all three of its meshes are
 * there, then as the model from one frame on.
 *
 * Without a renderer that uploads this way (WebGL2, tests, workers) every mesh
 * counts as resident at once, as before.
 */

import type { FigureMesh } from "./instances";
import { noteFrameTime } from "./meshBudget";
import { hasVertices, letGo } from "./meshVertices";

let uploader = false;
const queue: FigureMesh[] = [];
const queued = new Set<number>();
const resident = new Set<number>();
let waits: { meshes: FigureMesh[]; done: () => void }[] = [];

/** A renderer that uploads meshes a slice a frame starts (true) or stops (false) taking them; stopped, every wait ends. */
export function setMeshUploader(on: boolean): void {
  uploader = on;
  if (on) return;
  queue.length = 0;
  queued.clear();
  resident.clear();
  const w = waits;
  waits = [];
  for (const x of w) x.done();
}

/** Asks for `meshes` to be put on the GPU ahead of their first draw; `done` once all of them are. */
export function makeResident(meshes: FigureMesh[], done?: () => void): void {
  if (!uploader) {
    done?.();
    return;
  }
  for (const m of meshes) {
    if (resident.has(m.id) || queued.has(m.id)) continue;
    queued.add(m.id);
    if (m.whole) queue.unshift(m);
    else queue.push(m);
  }
  if (!done) return;
  if (meshes.every((m) => resident.has(m.id))) done();
  else waits.push({ meshes, done });
}

/**
 * The next mesh asked for ahead of drawing, for the uploader (it says `markResident` once it is there). `onlyWhole`:
 * only one sent in one go (`FigureMesh.whole`), while playback starts and the others wait.
 */
export function nextToUpload(onlyWhole = false): FigureMesh | undefined {
  for (;;) {
    if (onlyWhole && !queue[0]?.whole) return undefined;
    const m = queue.shift();
    if (!m) return undefined;
    queued.delete(m.id);
    if (!resident.has(m.id)) return m;
  }
}

/** Meshes still waiting their turn. */
export function uploadsWaiting(): number {
  return queue.length;
}

/** The uploader has the whole of `m` on the GPU: the page lets go of its vertices where it can have them again. */
export function uploaded(m: FigureMesh): void {
  letGo(m);
  markResident(m.id, true);
}

/** Whether a mesh can be drawn: on the GPU, or its vertices here to put there. */
export function meshHere(m: FigureMesh): boolean {
  return hasVertices(m) || resident.has(m.id);
}

/** The uploader has put a mesh on the GPU (true), or let it go (false). */
export function markResident(id: number, on: boolean): void {
  if (!on) {
    resident.delete(id);
    return;
  }
  resident.add(id);
  if (!waits.length) return;
  const ready = waits.filter((w) => w.meshes.every((m) => resident.has(m.id)));
  if (!ready.length) return;
  waits = waits.filter((w) => !ready.includes(w));
  for (const w of ready) w.done();
}

/**
 * How long after playback starts pack work waits (models asked of the worker,
 * meshes put on the GPU ahead of their draw), ms: the start of playback is
 * the busiest stretch of a recording (tracks built, figures first placed), and
 * sixty models arriving into it still cost ten frames over 20 ms.
 */
export const PLAYBACK_HOLD_MS = 2000;
let holdUntil = 0;
let wasPlaying = false;
let held: (() => void)[] = [];

/** The engine's frame: whether the recording plays, at `now` (ms, the frame's clock). */
export function notePlayback(playing: boolean, now: number): void {
  // The clock renderers stamp drawn meshes with (`meshBudget.ts`).
  noteFrameTime(now);
  if (playing && !wasPlaying) holdUntil = now + PLAYBACK_HOLD_MS;
  else if (!playing) holdUntil = 0;
  wasPlaying = playing;
  if (held.length && now >= holdUntil) {
    const go = held;
    held = [];
    for (const f of go) f();
  }
}

/** Whether playback started less than `PLAYBACK_HOLD_MS` ago. */
export function playbackStarting(now: number = performance.now()): boolean {
  return now < holdUntil;
}

/** Runs `f` now, or once the start of playback is over (`PLAYBACK_HOLD_MS`). */
export function afterPlaybackStart(
  f: () => void,
  now: number = performance.now(),
): void {
  if (!playbackStarting(now)) {
    f();
    return;
  }
  held.push(f);
  // Let go by the frames (`notePlayback`), or by the clock should no frame come (a page in the background, a
  // view that stopped drawing): a model asked for is never held for good.
  if (held.length === 1) setTimeout(() => notePlayback(wasPlaying, performance.now()), holdUntil - now + 50);
}

/** Whether a mesh is on the GPU, or there is no uploader to wait for. */
export function meshResident(id: number): boolean {
  return !uploader || resident.has(id);
}
