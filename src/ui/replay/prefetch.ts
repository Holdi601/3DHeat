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
import { aimSteps } from '../../figures/aim';
import { firesSteps } from '../../data/fires';
import { hitsOfSteps } from '../../vehicle/hits';

/** Idle time left in a frame below which no step starts. */
const MIN_IDLE_MS = 6;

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
export function warmReplay(engine: Engine | null, d: Dataset, session: number, persons: readonly number[]): () => void {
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
  const step = (idle: Idle) => {
    if (stopped) return;
    while (idle.timeRemaining() >= MIN_IDLE_MS) {
      // The motion model first (a step of it each call, `data/slices.ts`), then the figures, then the tracks.
      if (!motionDone) {
        MotionModel.of(d);
        motionDone = MotionModel.ready(d);
        continue;
      }
      if (!aimDone) {
        for (let k = 0; k < 64 && !aimDone; k++) aimDone = !!aim.next().done;
        continue;
      }
      if (!hitsDone) {
        for (let k = 0; k < 64 && !hitsDone; k++) hitsDone = !!hits.next().done;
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
