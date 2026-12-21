/**
 * What the sharing smokes read of a page (`tools/smoke-session-shareapp.mjs`), a member's beside the host's: the loaded
 * laps number for number with what is said of them, and every body the page draws. Loaded only when a probe asks for it
 * (`__heat3dSession.room.probe()`), so the released app can be checked itself, not only a development build.
 */

import { CATALOG } from '../figures/catalog';
import { loadPackFigures, ownGameModel, packFigureLoaded } from '../figures/figurepack';
import { meshOf } from '../figures/instances';
import { matchCar } from '../race/carMatch';
import { readPackCarData } from '../race/carPack';
import { raceClock, useRaceStore } from '../state/raceStore';
import { useStore } from '../state/store';
import { modelNeedsOf } from './neededModels';

export { loadLapFiles } from '../ui/race/actions';
export { raceClock, useRaceStore };

const hash = async (b: Blob | ArrayBuffer): Promise<string> =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', b instanceof Blob ? await b.arrayBuffer() : b))]
    .slice(0, 8)
    .map((x) => x.toString(16).padStart(2, '0'))
    .join('');

/** The laps with a hash of their channels, and the reference, focus, hidden laps, tab and clock offsets. */
export async function lapsHere(): Promise<{ laps: string[]; reference: string | null; focus: string | null; hidden: string[]; tab: string; offsets: [string, number][] }> {
  const s = useRaceStore.getState();
  const laps = await Promise.all(
    s.laps.map(async (l) => [l.id, l.game, l.track, l.car.name, l.count, Object.keys(l.channels).join(), await hash(new Blob(Object.values(l.channels) as Float32Array<ArrayBuffer>[]))].join('|')),
  );
  return { laps, reference: s.referenceId, focus: s.focusId, hidden: Object.keys(s.hidden).filter((k) => s.hidden[k]), tab: s.tab, offsets: [...s.offsets].map(([k, x]) => [k, Math.round(x * 1e6) / 1e6]) };
}

/** Hashes of the bodies drawn: each lap's car of a car file (its shape, its images), each pack figure and unit model as it is built here (its mesh, its joints). */
export async function bodiesHere(): Promise<Record<string, string>> {
  const s = useRaceStore.getState();
  const out: Record<string, string> = {};
  for (const l of s.laps) {
    const { pack, car } = matchCar(l.car, l.game, s.carPacks);
    if (!pack || !car || car.absent) continue;
    const { blob } = pack;
    out[car.key] = [await hash(await readPackCarData(pack, car)), ...(blob ? await Promise.all((car.images ?? []).map((i) => hash(blob.slice(i.at, i.at + i.bytes)))) : [])].join();
  }
  const needs = modelNeedsOf(useStore.getState().dataset);
  const names = [...needs.figures, ...[...needs.byGame].flatMap(([game, units]) => [...units].map((u) => ownGameModel(game, u) ?? `${game}:${u}`))];
  await loadPackFigures(names);
  for (const name of names) {
    const t = packFigureLoaded(name) ? CATALOG[name]?.build() : null;
    out[name] = t ? await hash(new Blob([meshOf(t).data as Float32Array<ArrayBuffer>, JSON.stringify([t.triangles, t.min, t.max, t.rig ?? null])])) : 'not here';
  }
  return out;
}
