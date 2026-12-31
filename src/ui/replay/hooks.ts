import { useEffect, useState } from 'react';
import { useEngine } from '../EngineContext';
import { useStore } from '../../state/store';
import { rowsOf } from '../../state/lineage';
import type { Dataset } from '../../state/types';

/**
 * The shown dataset for a panel that reads no heights (`rowsOf`): the same object when the ground fit moves units
 * onto the level, so such a panel is not drawn again, nor what it worked out made again, a few seconds after a load.
 * Anything that reads a height (a flight to a row) takes `withHeights` of it.
 */
export function useRowsDataset(): Dataset | null {
  return useStore((s) => (s.dataset ? rowsOf(s.dataset) : null));
}

/** `d` with the heights shown now: the store's dataset when it has `d`'s rows, else `d`. */
export function withHeights(d: Dataset): Dataset {
  const now = useStore.getState().dataset;
  return now && rowsOf(now) === rowsOf(d) ? now : d;
}

/** The playhead, read every `ms`: for lists that say what is live without re-rendering at frame rate. */
export function usePlayhead(ms = 500): number {
  const engine = useEngine();
  const [now, setNow] = useState(() => engine?.live.playhead ?? 0);
  useEffect(() => {
    if (!engine) return;
    const id = setInterval(() => {
      const p = engine.live.playhead;
      setNow((was) => (was === p ? was : p));
    }, ms);
    return () => clearInterval(id);
  }, [engine, ms]);
  return now;
}

/** mm:ss.s from `start`. */
export function clock(seconds: number): string {
  // Rounded first: the last twentieth of a minute read 0:60.0.
  const s = Math.round(Math.max(0, seconds) * 10) / 10;
  const m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(1).padStart(4, '0')}`;
}
