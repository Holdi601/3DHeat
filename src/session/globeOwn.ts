/**
 * Where somebody looks and points on the World map says where their recording is, or the rows of a file they opened
 * there: with something of their own on it that is not shared, the camera, the pointer and the limits of a place go to
 * nobody until they say so (`ui/session/GlobeAlone.tsx`), for that very recording or file and this session.
 */

import { create } from "zustand";
import { useGlobeLayers } from "../globe/layerStore";
import { useGlobeUnits } from "../globe/unitsStore";
import { useStore } from "../state/store";
import { dataKey } from "../notes/anchors";
import { dataMayGo, inSession } from "./goesOut";
import { onShareOver } from "./shareTurn";

/** What the viewer said yes to, as `ownOnMap` names it. */
export const useGlobeYes = create<{ yes: string }>(() => ({ yes: "" }));
onShareOver(() => useGlobeYes.setState({ yes: "" }));

/** Numbers for the files opened on the map: another file, even of the same name, is another question. */
const ids = new WeakMap<object, number>();
let next = 1;
const idOf = (o: object): number => {
  let n = ids.get(o);
  if (n === undefined) ids.set(o, (n = next++));
  return n;
};

/** What of this viewer's own is on the World map and not shared; '' for nothing. */
export function ownOnMap(): string {
  const { dataset } = useStore.getState();
  const l = useGlobeLayers.getState();
  const own: string[] = [];
  const ofRecording = !!l.data && !!l.from && l.from === dataset;
  if (dataset && (useGlobeUnits.getState().recording || ofRecording) && !dataMayGo())
    own.push(`d${dataKey(dataset)}`);
  // The example that comes with 3DHeat is everybody's.
  const sample = !!l.data?.credit && !l.tracks && !l.days;
  if (l.data && !ofRecording && !sample) own.push(`f${idOf(l.data)}`);
  if (l.shapes) own.push(`s${idOf(l.shapes)}`);
  return own.join(" ");
}

/** Whether the others may see where this viewer looks and points on the World map. */
export function placeMayGo(): boolean {
  if (!inSession()) return true;
  const own = ownOnMap();
  return !own || useGlobeYes.getState().yes === own;
}
