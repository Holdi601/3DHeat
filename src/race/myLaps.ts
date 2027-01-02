/**
 * The user's own recorded laps on this computer: the lap folders of the programs that record them, listed by the app's
 * server (native/crates/extractors/src/my_laps.rs) by path alone. The course, the car, the class and the time of each
 * lap are in its path, so the list needs no file to be opened. Only the app has it; a plain browser has no such list.
 */

import { create } from 'zustand';
import { ask, findManager, type Route } from '../extractors/manager';
import type { PickedFile } from '../data/filePick';
import { carFromPath, courseFromPath } from './carNames';

export interface MyLap {
  place: string;
  /** In the place's folder, `/` between folders; the lap file, not its telemetry. */
  path: string;
  /** Its telemetry lies beside it. */
  tele: boolean;
  bytes: number;
  /** ms since 1970. */
  when: number;
  seconds?: number;
  /** From a standing start: its first corner is not that of a lap begun at speed. */
  standing: boolean;
}

export interface MyCar {
  key: string;
  name: string;
  cls: string;
  laps: MyLap[];
  best?: number;
  when: number;
}

export interface MyCourse {
  key: string;
  /** Empty for a course nobody has named. */
  name: string;
  cars: MyCar[];
  laps: number;
  when: number;
}

/** So many laps of one car are loaded at once: what a lap tool takes. */
export const AT_ONCE = 8;

interface MyLaps {
  state: 'not' | 'looking' | 'there';
  courses: MyCourse[];
  route: Route | null;
}

export const useMyLaps = create<MyLaps>(() => ({ state: 'not', courses: [], route: null }));

const isRow = (r: unknown): r is [string, number, number] => Array.isArray(r) && typeof r[0] === 'string' && typeof r[1] === 'number' && typeof r[2] === 'number';
const TELE = /\.tele\.gz$/i;

/** When the lap was driven: FH Companion writes it into the name; else when the file was made. */
function drivenAt(name: string, changed: number): number {
  const m = /^(\d{4})-(\d\d)-(\d\d)_(\d\d)-(\d\d)-(\d\d)_/.exec(name);
  const at = m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() : Number.NaN;
  return Number.isFinite(at) ? at : changed;
}

/** The laps of the answer by course and car: the course driven last first, and in it the car driven last. Runs that never got to the finish are left out. */
export function readMyLaps(answer: unknown): MyCourse[] {
  const places = (answer as { places?: unknown } | null)?.places;
  const courses = new Map<string, MyCourse>();
  for (const p of Array.isArray(places) ? (places as { id?: unknown; files?: unknown }[]) : []) {
    if (typeof p?.id !== 'string' || !Array.isArray(p.files)) continue;
    const rows = p.files.filter(isRow);
    const teles = new Set(rows.filter((r) => TELE.test(r[0])).map((r) => r[0].replace(TELE, '')));
    for (const [path, bytes, changed] of rows) {
      const parts = path.split('/');
      const file = parts[parts.length - 1];
      if (TELE.test(path) || parts[0] === 'unfinished') continue;
      const at = courseFromPath(path);
      const folder = parts.slice(0, -1).join('/');
      const from = carFromPath(path);
      const seconds = Number(/_(\d+(?:\.\d+)?)s(?:_| |\.json)/.exec(file)?.[1]);
      const lap: MyLap = { place: p.id, path, tele: teles.has(path), bytes, when: drivenAt(file, changed), standing: /_standing/.test(file), ...(seconds > 0 && { seconds }) };
      // Other programs' laps, as the user sorted them: a folder per course, in it one per car.
      const own = at ? '' : (parts.length > 1 ? parts[0] : '');
      const key = at?.key ?? `${p.id}|${own || file}`;
      const unnamed = at && /^course_-?\d/.test(at.name);
      const course = courses.get(key) ?? { key, name: at ? (unnamed ? '' : at.name) : own || file, cars: [], laps: 0, when: 0 };
      courses.set(key, course);
      const cls = at ? (parts[parts.findIndex((x) => courseFromPath(`${x}/`)) + 1] ?? '') : '';
      const carKey = `${from.ordinal ?? from.name ?? folder}|${cls}`;
      const carName = from.name ?? (from.ordinal === undefined ? (at ? '' : parts.slice(1, -1).join(' · ')) : `#${from.ordinal}`);
      let car = course.cars.find((c) => c.key === carKey);
      if (!car) course.cars.push((car = { key: carKey, name: carName, cls, laps: [], when: 0 }));
      car.laps.push(lap);
      if (lap.seconds && !(car.best! <= lap.seconds)) car.best = lap.seconds;
      car.when = Math.max(car.when, lap.when);
      course.when = Math.max(course.when, lap.when);
      course.laps++;
    }
  }
  const out = [...courses.values()].sort((a, b) => b.when - a.when);
  for (const c of out) c.cars.sort((a, b) => b.when - a.when);
  return out;
}

/** The laps of a car to load together: the one driven last, and the quickest. */
export function lapsToLoad(car: MyCar, most = AT_ONCE): MyLap[] {
  const last = car.laps.reduce((a, b) => (b.when > a.when ? b : a));
  const quick = car.laps.filter((l) => l !== last).sort((a, b) => (a.seconds ?? Infinity) - (b.seconds ?? Infinity));
  return [last, ...quick.slice(0, most - 1)];
}

/** Looks for the laps of this computer; again each time it is asked, as new ones come with every drive. */
export async function lookForMyLaps(): Promise<void> {
  if (useMyLaps.getState().state === 'looking') return;
  const had = useMyLaps.getState().courses;
  useMyLaps.setState({ state: 'looking' });
  const m = await findManager().catch(() => null);
  const answer = m && (await ask(m.route, 'GET', '/laps').catch(() => null));
  useMyLaps.setState({ state: 'there', route: m?.route ?? null, courses: answer ? readMyLaps(answer) : had });
}

/** The files of these laps, each lap file with its telemetry, under the paths they have: as if the folder had been picked. */
export async function fetchMyLaps(laps: readonly MyLap[], said?: (done: number) => void): Promise<PickedFile[]> {
  const { route } = useMyLaps.getState();
  if (!route) return [];
  const out: PickedFile[] = [];
  const get = async (l: MyLap, path: string) => {
    const res = await fetch(`${route.base}/laps/file?${new URLSearchParams({ place: l.place, path })}`, { headers: route.headers, cache: 'no-store' });
    if (!res.ok) throw new Error(path.split('/').pop());
    out.push({ file: new File([await res.blob()], path.split('/').pop()!), relativePath: path });
  };
  for (const [k, l] of laps.entries()) {
    await get(l, l.path);
    if (l.tele) await get(l, `${l.path}.tele.gz`);
    said?.(k + 1);
  }
  return out;
}
