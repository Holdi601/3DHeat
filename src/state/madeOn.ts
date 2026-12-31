/**
 * What was on screen when a picture, a view or a chart's numbers were made: the data by its key, the map by the digest
 * of its name, the laps by the digest of their ids (`<data>|<map>|<laps>`, each empty where there was none), and `+`
 * after it where something else out of recordings was drawn too. Kept with it, so a session can tell what it shows
 * (`session/outTables.ts`) without its names.
 */

import { dataKey } from '../notes/anchors';
import { shortHash } from '../session/shortHash';
import { useRaceStore } from './raceStore';
import { useStore } from './store';

export const mapKey = (name: string): string => (name ? shortHash(`map|${name.toLowerCase()}`) : '');
const ofLaps = new WeakMap<object, string>();
export function lapsKey(): string {
  const { laps } = useRaceStore.getState();
  if (!laps.length) return '';
  const key = ofLaps.get(laps) ?? shortHash(`laps|${laps.map((l) => l.id).sort().join('|')}`);
  ofLaps.set(laps, key);
  return key;
}

/** What else is drawn (`session/goesOut.ts`: a heat map from tiles, a vehicle's hits). */
let also: () => boolean = () => false;
export function sayAlso(of: () => boolean): void {
  also = of;
}

export function madeOn(): string {
  const { dataset, level } = useStore.getState();
  return `${dataset ? dataKey(dataset) : ''}|${mapKey(level?.name ?? '')}|${lapsKey()}${also() ? '+' : ''}`;
}

const MADE_ON = /^[\w-]{0,40}\|[a-z0-9]{0,10}\|[a-z0-9]{0,10}\+?$/;
export const readMadeOn = (v: unknown): { on?: string } => (typeof v === 'string' && MADE_ON.test(v) ? { on: v } : {});
