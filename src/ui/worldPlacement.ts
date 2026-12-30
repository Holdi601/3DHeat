import { useEffect } from 'react';
import { useStore } from '../state/store';
import { changedPlants, PLANT_FLOATS, PLANT_X, PLANT_Y, PLANT_Z, type LevelPlants } from '../render/plants';
import type { GeoPlacement } from '../state/types';
import { movePoint, reproject, samePlacement, streamBounds } from '../world/reproject';
import { theatreById } from '../world/theatres';

/** World units a square of the map shares one turn over (`movedPlants`). */
const TURN_CELL = 5000;

/**
 * A backdrop's placed things moved with it: each foot by the move itself, its turn by what the move does round the
 * foot (its two ground directions, a metre long each; up stays up). A move that mirrors the world mirrors the
 * placements, their shapes stay. What it does round a foot changes over many kilometres only: worked out once a
 * `TURN_CELL`.
 */
export function movedPlants(p: LevelPlants, move: (x: number, y: number, z: number) => { x: number; y: number; z: number }): LevelPlants {
  const turns = new Map<string, [number, number, number, number]>();
  const turnAt = (x: number, y: number, z: number): [number, number, number, number] => {
    const [cx, cz] = [Math.floor(x / TURN_CELL), Math.floor(z / TURN_CELL)];
    const key = `${cx},${cz}`;
    let t = turns.get(key);
    if (!t) {
      const [mx, mz] = [(cx + 0.5) * TURN_CELL, (cz + 0.5) * TURN_CELL];
      const [e, w, n, s] = [move(mx + 100, y, mz), move(mx - 100, y, mz), move(mx, y, mz + 100), move(mx, y, mz - 100)];
      turns.set(key, (t = [(e.x - w.x) / 200, (e.z - w.z) / 200, (n.x - s.x) / 200, (n.z - s.z) / 200]));
    }
    return t;
  };
  return changedPlants(p, (rows) => {
    for (let o = 0; o < rows.length; o += PLANT_FLOATS) {
      const [x, y, z] = [rows[o + PLANT_X], rows[o + PLANT_Y], rows[o + PLANT_Z]];
      const at = move(x, y, z);
      const [xx, zx, xz, zz] = turnAt(x, y, z);
      for (let c = 0; c < 3; c++) {
        const [a, b] = [rows[o + c], rows[o + 8 + c]];
        rows[o + c] = xx * a + xz * b;
        rows[o + 8 + c] = zx * a + zz * b;
      }
      rows[o + PLANT_X] = at.x;
      rows[o + PLANT_Y] = at.y;
      rows[o + PLANT_Z] = at.z;
    }
  });
}

/**
 * Keeps a world backdrop under the data. A backdrop built for a theatre on
 * its own reference, or under one recording, is moved when data on another
 * reference is loaded (or the same data with other axes), so the tracks and
 * the ground meet whichever came first. Mounted with the canvas overlay, not
 * in a panel, because a closed panel is not mounted at all.
 */
export function useBackdropUnderData(): void {
  const level = useStore((s) => s.level);
  const geo = useStore((s) => s.dataset?.geo);
  const axes = useStore((s) => s.dataset?.axes);
  const setLevel = useStore((s) => s.setLevel);
  useEffect(() => {
    if (!geo || level?.kind !== 'model' || !level.placement) return;
    const to: GeoPlacement = { geo, axes: axes ?? null };
    if (samePlacement(level.placement, to)) return;
    // A streamed theatre's level has no triangles: its box is worked out on the
    // new placement (an empty mesh moved has none, and an infinite box hides
    // the whole scene), its names moved one by one.
    const from = level.placement;
    const th = level.stream ? theatreById(level.stream.theatre) : undefined;
    if (level.stream && th && level.vertices.length === 0) {
      const { bounds, band } = streamBounds(to, th.box);
      setLevel({
        ...level,
        bounds,
        ...(level.labels ? { labels: level.labels.map((l) => ({ ...l, ...movePoint(l, from, to) })) } : {}),
        ...(level.relief ? { relief: { ...level.relief, lowY: band.minY, highY: band.maxY } } : {}),
        placement: to,
      });
      return;
    }
    const sets = [level.indices, level.structureIndices, level.waterIndices, level.navIndices];
    const present = sets.filter((s): s is Uint32Array => !!s);
    const r = reproject(level.vertices, present, level.placement, to);
    const moved = new Map(present.map((s, i) => [s, r.indices[i]]));
    const lowY = level.relief?.lowY;
    const highY = level.relief?.highY;
    const band = lowY !== undefined && highY !== undefined ? r.band(lowY, highY) : null;
    setLevel({
      ...level,
      vertices: r.vertices,
      indices: moved.get(level.indices)!,
      ...(level.structureIndices ? { structureIndices: moved.get(level.structureIndices) } : {}),
      ...(level.waterIndices ? { waterIndices: moved.get(level.waterIndices) } : {}),
      ...(level.navIndices ? { navIndices: moved.get(level.navIndices) } : {}),
      ...(level.plants ? { plants: movedPlants(level.plants, (x, y, z) => movePoint({ x, y, z }, from, to)) } : {}),
      bounds: r.bounds,
      ...(level.labels ? { labels: level.labels.map((l) => ({ ...l, ...r.move(l.x, l.y, l.z) })) } : {}),
      ...(level.relief && band ? { relief: { ...level.relief, ...band } } : {}),
      placement: to,
    });
  }, [level, geo, axes, setLevel]);
}
