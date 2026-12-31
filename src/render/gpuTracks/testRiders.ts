/**
 * Made-up people in made-up vehicles, for `rides.test.ts` and `tools/check-gpu-riders.mjs` (the shader itself, in a
 * browser). Synthetic only.
 */

import { box } from '../../race/geometry';
import { dataset, type Row } from '../../damage/testRows';
import type { Dataset } from '../../state/types';
import { CATALOG } from '../../figures/catalog';
import { finish, LOCAL, newKit, type Template } from '../../figures/kit';

function made(...boxes: [number, number, number, number, number, number][]): Template {
  const k = newKit();
  for (const b of boxes) box(k.team, LOCAL, ...b, [0.5, 0.5, 0.5]);
  return finish(k, 'ground');
}
/** As in `cabin.test.ts`: a cab, behind it an open bed one metre up. */
const openTruck = () => made([0, 0, 0.5, 6, 2.4, 1], [2, 0, 1.3, 2, 2.4, 1.6], [-1, -1.15, 1.25, 4, 0.1, 0.5], [-1, 1.15, 1.25, 4, 0.1, 0.5]);
const van = () => made([0, 0, 0.5, 6, 2.4, 1], [0, 0, 1.6, 6, 2.4, 1.2]);

function heli(): Template {
  const k = newKit();
  box(k.team, LOCAL, 0, 0, 0, 7, 1.6, 2, [0.5, 0.5, 0.5]);
  box(k.team, LOCAL, -5, 0, 0.5, 5, 0.4, 0.5, [0.5, 0.5, 0.5]);
  return finish(k, 'centre');
}

export const RIDERS = 5;
const END = 12;
/** A vehicle driving a curve, five people in it from 2 s to 8 s whose own rows lag behind, and somebody on foot. */
export function match(vehicle: string): Dataset {
  const rows: (Row & { x: number; z: number })[] = [];
  for (let t = 0; t <= END; t++) {
    const x = 10 + 30 * Math.sin(t / 6);
    const z = 20 - 30 * Math.cos(t / 6);
    rows.push({ time: t, who: 'Truck #1', Figure: vehicle, RidingUnit: '', Riding: '', x, z });
    for (let p = 0; p < RIDERS; p++) {
      const inside = t >= 2 && t < 8;
      rows.push({ time: t, who: `P${p}`, Figure: 'soldier', RidingUnit: inside ? 'Truck #1' : '', Riding: inside ? 'Truck' : '', x: inside ? x - 4 : -50 - p * 3, z: inside ? z - 1 : t * 0.5 });
    }
    rows.push({ time: t, who: 'Walker', Figure: 'soldier', RidingUnit: '', Riding: '', x: 80, z: t });
  }
  const d = dataset(rows.map(({ x: _x, z: _z, ...r }) => r));
  return Object.assign(d, { px: Float32Array.from(rows, (r) => r.x), pz: Float32Array.from(rows, (r) => r.z), timeSorted: true, personShared: null, lifetime: null, yaw: Float32Array.from(rows, (r) => (r.who === 'Truck #1' ? r.time / 6 + Math.PI / 2 : 0)), pitch: null, timeRange: [0, END], bounds: { minX: -100, minY: 0, minZ: -100, maxX: 100, maxY: 10, maxZ: 100 } });
}

/** What the driver of `drives` is by when: on foot, flying, on foot again, in a truck. */
export const PASSENGERS = 4;
export const DRIVES: [from: number, figure: string][] = [[0, 'soldier'], [3, 'madeup-heli'], [6, 'soldier'], [8, 'madeup-open-truck'], [11, 'soldier']];
/**
 * A recording that writes a vehicle on the rows of who drives it (Squad): one player (`Ann`) all of `DRIVES`,
 * `PASSENGERS` who ride with her from 8 s to 10 s, and somebody on foot.
 */
export function drives(): Dataset {
  const rows: (Row & { x: number; z: number })[] = [];
  for (let k = 0; k <= END * 2; k++) {
    const t = k / 2;
    const now = DRIVES.filter(([from]) => from <= t).pop()![1];
    rows.push({ time: t, who: 'Ann', Figure: now, RidingUnit: '', Riding: '', x: 4 * t, z: 2 * Math.sin(t) });
    const rides = t >= 8 && t <= 10;
    for (let p = 0; p < PASSENGERS; p++) rows.push({ time: t, who: `B${p}`, Figure: 'soldier', RidingUnit: rides ? 'Ann' : '', Riding: rides ? 'Truck' : '', x: rides ? 4 * t - 1 : -20 - p * 3, z: t });
    rows.push({ time: t, who: 'Walker', Figure: 'soldier', RidingUnit: '', Riding: '', x: 60, z: t });
  }
  const d = dataset(rows.map(({ x: _x, z: _z, ...r }) => r));
  return Object.assign(d, { px: Float32Array.from(rows, (r) => r.x), pz: Float32Array.from(rows, (r) => r.z), timeSorted: true, personShared: null, lifetime: null, yaw: Float32Array.from(rows, () => Math.PI / 2), pitch: null, timeRange: [0, END], bounds: { minX: -100, minY: 0, minZ: -100, maxX: 100, maxY: 10, maxZ: 100 } });
}

export function vehicles(): void {
  CATALOG['madeup-heli'] = { domain: 'air', cls: 'helicopter', build: heli };
  CATALOG['madeup-open-truck'] = { domain: 'ground', cls: 'truck', build: openTruck };
  CATALOG['madeup-van'] = { domain: 'ground', cls: 'van', build: van };
}

export function noVehicles(): void {
  delete CATALOG['madeup-open-truck'];
  delete CATALOG['madeup-van'];
  delete CATALOG['madeup-heli'];
}
