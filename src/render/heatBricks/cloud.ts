/**
 * The cloud from heat bricks as the viewer offers it: a pick drawn from tiles (heatTiles/tileHeat.ts) that has a
 * height column also gets the core's octree once the heat is shown as a cloud, so "Cloud" works on loads too big
 * for rows. The octree is built only when the cloud is asked for; the tiles stand in until its first field shows.
 *
 * The state here is what the heat display's hint says while it builds.
 */

import { create } from 'zustand';
import { HeatBrickSource, type BrickTransport } from './source';
import type { BrickPlace } from './cloudGrid';

export interface BrickCloudState {
  /** A pick drawn from tiles can have a cloud (it has a height column). */
  possible: boolean;
  /** The octree is being built or read: 0..1, and whether every brick in view is drawn. */
  building: boolean;
  fraction: number;
  error: string;
}

const OFF: BrickCloudState = { possible: false, building: false, fraction: 0, error: '' };

export const useBrickCloud = create<BrickCloudState>(() => ({ ...OFF }));

/** The engine side this needs (`render/engine.ts`). */
export interface BrickEngine {
  setHeatBricks(s: HeatBrickSource | null): void;
  heatBricks(): HeatBrickSource | null;
  invalidate(n?: number): void;
}

let current: { engine: BrickEngine; transport: BrickTransport; place: BrickPlace; src: HeatBrickSource | null; timer: ReturnType<typeof setInterval>; unsubscribe: () => void } | null = null;

/**
 * A pick's cloud: its octree asked for once the heat display is the cloud (`display` the store's now, `watch` its
 * changes), drawn by the engine while no rows are loaded.
 */
export function startBrickCloud(engine: BrickEngine, transport: BrickTransport, place: BrickPlace, display: () => string, watch: (on: () => void) => () => void): void {
  stopBrickCloud();
  const begin = () => {
    if (!current || current.src || display() !== 'volume') return;
    const src = new HeatBrickSource(current.transport, current.place, () => engine.invalidate(1));
    current.src = src;
    engine.setHeatBricks(src);
    src.start();
  };
  const tick = () => {
    const src = current?.src;
    if (!src) return;
    const i = src.info;
    const st: BrickCloudState = {
      possible: true,
      building: !i || !i.complete || !src.settled,
      fraction: i ? (i.complete ? 1 : i.fraction) : 0,
      error: i?.error ?? '',
    };
    const was = useBrickCloud.getState();
    if (was.building !== st.building || was.fraction !== st.fraction || was.error !== st.error || !was.possible) useBrickCloud.setState(st);
  };
  current = { engine, transport, place, src: null, timer: setInterval(tick, 250), unsubscribe: watch(begin) };
  useBrickCloud.setState({ ...OFF, possible: true });
  begin();
}

export function stopBrickCloud(): void {
  if (!current) return;
  clearInterval(current.timer);
  current.unsubscribe();
  if (current.src) {
    if (current.engine.heatBricks() === current.src) current.engine.setHeatBricks(null);
    current.src.dispose();
  }
  current = null;
  useBrickCloud.setState({ ...OFF });
}

export function brickCloudSource(): HeatBrickSource | null {
  return current?.src ?? null;
}
