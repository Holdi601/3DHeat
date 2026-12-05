import { createContext, useContext, useEffect, useRef } from 'react';
import type { Engine } from '../render/engine';
import { frameEnd } from '../render/frameEnd';

export const EngineContext = createContext<Engine | null>(null);

export function useEngine(): Engine | null {
  return useContext(EngineContext);
}

/**
 * Runs `cb` on the browser's frame clock so it can write engine state straight
 * to the DOM.
 *
 * The playhead and the perf counters change every frame; routing them through
 * React state would re-render the panels 60 times a second just to move a few
 * numbers, and that cost would land on the same thread as the render loop.
 */
export function useAnimationFrame(cb: () => void, enabled = true, phase: 'before' | 'after' = 'after'): void {
  const ref = useRef(cb);
  ref.current = cb;
  useEffect(() => {
    if (!enabled) return;
    // Right after the engine's frame while one draws (`frameEnd`): the same camera and time as the scene.
    const run = () => ref.current();
    const subs = phase === 'before' ? frameEnd.before : frameEnd.subs;
    subs.add(run);
    let id = requestAnimationFrame(function tick() {
      id = requestAnimationFrame(tick);
      if (!frameEnd.live) ref.current();
    });
    return () => {
      subs.delete(run);
      cancelAnimationFrame(id);
    };
  }, [enabled, phase]);
}
