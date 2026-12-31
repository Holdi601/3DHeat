/**
 * What a jump in the replay needs, worked out before the jump while the
 * viewer is idle. Seeking to a new moment brings dozens of units on screen at
 * once; each is first seen there - its figure built, its flight data worked
 * out for its label - and done in that frame, it held the frame for a second
 * on the first jump and a tenth of one on each later one. The caster knows
 * its moments ahead: it warms them while the viewer reads the list or watches
 * the moment before (`Caster.tsx`).
 *
 * Work runs in idle callbacks and stops while less than `MIN_IDLE_MS` of the
 * frame is left, so it does not take frames from a camera move.
 */

import { requestFlightSeries } from '../../data/flight';
import type { Engine } from '../../render/engine';
import type { Dataset } from '../../state/types';
import { MotionModel } from '../../figures/motion';
import { useStore } from '../../state/store';
import { heightsSettling } from '../../state/lineage';
import { aimSteps } from '../../figures/aim';
import { firesSteps } from '../../data/fires';
import { hitsOfSteps } from '../../vehicle/hits';

/** Idle time left in a frame below which no step starts. */
const MIN_IDLE_MS = 6;
/**
 * The most one idle callback works, whatever time the browser says is left: an idle stretch the browser
 * reckoned long (no frame asked for yet) let a callback run 45 ms, and the frame asked for meanwhile waited.
 */
const IDLE_CAP_MS = 8;
/** The most a run of small steps (the aim, the hits) takes before the time left is asked again. */
const BATCH_MS = 1.5;

type Idle = { timeRemaining(): number; didTimeout?: boolean };

function onIdle(f: (d: Idle) => void): () => void {
  const g = globalThis as { requestIdleCallback?: (f: (d: Idle) => void, o?: { timeout: number }) => number; cancelIdleCallback?: (id: number) => void };
  if (g.requestIdleCallback) {
    const id = g.requestIdleCallback(f, { timeout: 2000 });
    return () => g.cancelIdleCallback?.(id);
  }
  const id = setTimeout(() => f({ timeRemaining: () => 8 }), 50);
  return () => clearTimeout(id);
}

/**
 * Warms the replay for `persons` (in the order given: the next moment's
 * first) in `session`: the motion model, the guns' aim, the hits, the fires, the
 * dataset's figures, then each track's flight data.
 * Returns a function that stops it.
 */
export function warmReplay(engine: Pick<Engine, 'warmFigures' | 'placesOnGpu'> | null, d: Dataset, session: number, persons: readonly number[]): () => void {
  let stopped = false;
  let cancel: () => void = () => undefined;
  const figures = engine ? engine.warmFigures(d) : null;
  let figuresDone = !figures;
  let motionDone = false;
  // The aim of the guns (steps of a fraction of a millisecond) and the fires: worked out once a dataset.
  const aim = aimSteps(d);
  let aimDone = false;
  const hits = hitsOfSteps(d);
  let hitsDone = false;
  // The fires a step of about a millisecond at a time (worked out whole, a battle's held an idle callback for 0.1 s).
  const fires = firesSteps(d);
  let firesDone = false;
  // Small steps one after another until done or `BATCH_MS` is up.
  const batch = (g: Generator<unknown, unknown, void>): boolean => {
    const until = performance.now() + BATCH_MS;
    do if (g.next().done) return true;
    while (performance.now() < until);
    return false;
  };
  const step = (idle: Idle) => {
    if (stopped) return;
    const until = performance.now() + IDLE_CAP_MS;
    while (idle.timeRemaining() >= MIN_IDLE_MS && performance.now() < until) {
      // The motion model first (a step of it each call, `data/slices.ts`), then the figures, then the tracks.
      if (!motionDone) {
        // Not where the GPU places the units: nothing there reads it, and it holds about 22 bytes a row.
        if (engine?.placesOnGpu(d) && useStore.getState().team.figures) {
          motionDone = true;
          continue;
        }
        MotionModel.of(d, session);
        // Heights still settling: the model waits for the ground fit's dataset (`heightsSettling`), the frames make it.
        motionDone = MotionModel.ready(d, session) || heightsSettling(d);
        continue;
      }
      if (!aimDone) {
        aimDone = batch(aim);
        continue;
      }
      if (!hitsDone) {
        hitsDone = batch(hits);
        continue;
      }
      if (!firesDone) {
        firesDone = !!fires.next().done;
        continue;
      }
      if (!figuresDone) {
        if (figures!.next().done) figuresDone = true;
        continue;
      }
      // The tracks' flight data: gathered a slice a frame and worked out in a worker (`requestFlightSeries`).
      for (const p of persons) requestFlightSeries(d, p, session);
      return;
    }
    cancel = onIdle(step);
  };
  cancel = onIdle(step);
  return () => {
    stopped = true;
    cancel();
  };
}
