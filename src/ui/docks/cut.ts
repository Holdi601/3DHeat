/**
 * The docks' cut: what the bar at the view's left edge, its keys and its wheel do. What is cut is `slice` in the
 * store, as ever (saved with a view, shared in a session, drawn by `src/cut`); here is only what the bar needs beside
 * it: the place with its storeys, the last cut, and whether it follows a player's floor.
 */

import { create } from 'zustand';
import { bandOf, dragBand, step, storeysOfBand, thicker, toHeight, toStoreys, UNDER, type Band } from '../../cut/moves';
import type { Under } from '../../cut/under';
import { anyCut, boxOf, movedBox, pushed, sideFacing, type BoxCut } from '../../cut/side';
import { followStep, JUMP_S, noFollow, WAIT_S, type FloorFollow } from '../../cut/follow';
import type { HeightCounts } from '../../cut/heights';
import type { CutPlace } from '../../cut/place';
import type { Storey } from '../../cut/storeys';
import { num, t } from '../../i18n';
import { useStore, type SliceSettings } from '../../state/store';
import type { Engine } from '../../render/engine';
import { storeyAt } from '../../cut/storeys';
import { toast } from '../shell/kit';
import { standOn, useEyeLevel } from './eyeLevel';

/** What is left of the map outside the cut: a trace, or nothing. */
export const TRACE = 0.18;

export interface Spot {
  kind: 'followed' | 'selected' | 'spot';
  y: number;
  name: string;
  /** Under the ground. */
  under?: boolean;
}

interface CutState {
  place: CutPlace | null;
  /** What lies under the ground; null: nothing, or not looked at yet. */
  under: Under | null;
  /** The rows the heat draws, by height; null while they are not counted. */
  drawn: HeightCounts | null;
  /** The units there now, in the cut and outside it; null with none. */
  units: { inside: number; outside: number } | null;
  /** Follow my floor, as the user left it. */
  follow: boolean;
  /** The user moved the cut by hand while following: it is theirs until they follow again. */
  released: boolean;
  /** Who is followed, by name; null: nobody. */
  followed: string | null;
  /** They are out: the cut stays on the floor they fell on. */
  fell: boolean;
  /** The one followed is out of the house, on no storey: everything is shown. */
  outside: boolean;
  /** The cut key is held: the wheel is the cut's. */
  held: boolean;
  /** The box with the exact numbers. */
  exact: boolean;
  /** The next drag on the map draws the box. */
  boxing: boolean;
}

const KEY = 'heat3d.cut.follow';
const kept = (): boolean => {
  try {
    return localStorage.getItem(KEY) !== '0';
  } catch {
    return true;
  }
};

export const useCut = create<CutState>()(() => ({ place: null, under: null, drawn: null, units: null, follow: kept(), released: false, followed: null, fell: false, outside: false, held: false, exact: false, boxing: false }));

const slice = () => useStore.getState().slice;
type Kept = Pick<SliceSettings, 'enabled' | 'axis' | 'center' | 'thickness' | 'mapTop' | 'under' | 'side' | 'box'>;
const keep = (s: SliceSettings): Kept => ({ enabled: s.enabled, axis: s.axis, center: s.center, thickness: s.thickness, mapTop: s.mapTop, under: s.under, side: s.side, box: s.box });
/** The cut taken away last, and whether it followed someone. */
let last: { cut: Kept; followed: boolean } | null = null;
let floor: FloorFollow = noFollow();
let who: number | null = null;
/** The camera went from one player on to another: the cut says whom it follows now. */
let passed = false;
/** Whether the one followed is under ground, since when, and the last look (match time). */
let tunnel = { below: false, since: -Infinity, t: -Infinity };
/** The cut there now is the followed one's floor, and goes with them. */
let theirs = false;

/** Where the followed, the selected and the clicked spot are now, set by the bar each frame; no state of React's. */
export const spots: { list: Spot[] } = { list: [] };

export const following = (s = useCut.getState()): boolean => s.follow && !s.released && s.followed !== null && (!!s.place?.storeys.length || !!s.under);

/** Sets the cut; by the viewer's hand it lets go of the followed floor, and says so. */
function put(patch: Partial<SliceSettings>, by: 'hand' | 'follow' | 'side' = 'hand'): void {
  const s = slice();
  if (by === 'hand' && following()) {
    useCut.setState({ released: true });
    toast(t('docks.cut.followOff'), 'info', 2200, 'cut');
  }
  if (anyCut(s) && !anyCut({ ...s, ...patch })) last = { cut: { ...keep(s), mapTop: s.mapTop ?? null }, followed: theirs };
  if (by !== 'side') theirs = by === 'follow';
  const both = s.clipHeat || s.clipLevel !== false;
  const on = anyCut({ ...s, ...patch }) && !anyCut(s);
  useStore.getState().patchSlice({ mapTop: null, under: undefined, ...(both ? {} : { clipHeat: true, clipLevel: true }), ...(on && s.mapTop === undefined ? { outsideOpacity: TRACE } : {}), ...patch });
}

/** The engine, for steps at eye level; the bar sets it. */
let engine: Engine | null = null;
export const setCutEngine = (e: Engine | null) => void (engine = e);

/** Standing at eye level nothing is cut: the steps are the storeys one stands on. */
export const atEye = (): boolean => !!useEyeLevel.getState().from;
/** The cut there was when the camera stood down; it is back when it is up again. */
let above: Kept | null = null;
export function eyeLevel(on: boolean): void {
  const s = slice();
  if (on && anyCut(s)) {
    above = keep(s);
    useStore.getState().patchSlice(NOTHING);
  } else if (!on && above) {
    if (!anyCut(s)) useStore.getState().patchSlice(above);
    above = null;
  }
}
function stand(k: number): void {
  const { place } = useCut.getState();
  if (!engine || !place?.storeys.length) return;
  if (k < 0 || k >= place.storeys.length) return void (k < 0 && toast(t('docks.cut.lowest'), 'info', 1600, 'cut'));
  standOn(engine, place.storeys[k].floor);
}

/** Everything again; the cut is kept for the next tap. */
export function clearCut(): void {
  if (anyCut(slice())) put(NOTHING);
}
const NOTHING: Partial<SliceSettings> = { enabled: false, side: undefined, box: undefined };

/** Everything, and back to the cut there was; with none yet: to whom one looks at, else the roof off. */
export function toggleCut(): void {
  const { place } = useCut.getState();
  if (atEye()) return;
  if (anyCut(slice())) return clearCut();
  if (last) {
    const again = last;
    put(again.cut);
    if (again.followed && useCut.getState().followed !== null) refollow();
    return;
  }
  if (!place) return;
  if (!cutToSpot()) stepCut(-1);
}

/** A storey up (1) or down (-1); a band without storeys by its own thickness. */
export function stepCut(dir: 1 | -1): void {
  const { place } = useCut.getState();
  if (!place) return;
  if (atEye()) return stand(storeyAt(place.storeys, engine?.cameraPose().position.y ?? 0) + dir);
  const r = step(useCut.getState().under ? { ...place, under: true } : place, slice(), dir);
  if (r.patch) put(r.patch);
  else if (r.end) toast(t('docks.cut.lowest'), 'info', 1600, 'cut');
}

export function thickerCut(dir: 1 | -1): void {
  const { place } = useCut.getState();
  if (atEye()) return;
  const patch = place && thicker(place, slice(), dir);
  if (patch) put(patch);
}

/** To storeys `a` to `b` of the place. */
export function cutToStoreys(a: number, b = a): void {
  const { place } = useCut.getState();
  if (atEye()) return stand(a);
  if (place?.storeys.length) put(toStoreys(place, a, b));
}

/** To the storey at a height, or a band around it. */
export function cutToHeight(y: number): void {
  const { place } = useCut.getState();
  if (atEye()) return stand(place ? storeyAt(place.storeys, y) : -2);
  if (place) put(toHeight(place, y));
}

/** Only what lies under the ground. */
export function cutUnder(): void {
  if (!atEye() && useCut.getState().under) put(UNDER);
}

/** To the one selected, followed or the spot clicked; false with none of them. */
export function cutToSpot(kind?: Spot['kind']): boolean {
  const list = spots.list;
  const s = kind ? list.find((x) => x.kind === kind) : (list.find((x) => x.kind === 'selected') ?? list.find((x) => x.kind === 'followed') ?? list.find((x) => x.kind === 'spot'));
  if (!s) return false;
  // On open ground what lies under it is a place of its own; in a house its cellar is a storey.
  if (s.under && !useCut.getState().place?.storeys.length) cutUnder();
  else cutToHeight(s.y);
  return true;
}

export function drag(from: Band, part: 'lo' | 'hi' | 'all', by: number): void {
  const { place } = useCut.getState();
  if (place) put(dragBand(place, from, part, by));
}

export const putBand = (patch: Partial<SliceSettings>): void => put(patch);

// ----------------------------------------------------------- from the side

/** The ground the map covers. */
const map = (): BoxCut | null => {
  const s = useStore.getState();
  return s.level?.kind === 'model' ? s.level.bounds : (s.dataset?.bounds ?? null);
};
/** What the side cuts have of the height: the band's, or none. */
const alone = (patch: Partial<SliceSettings>): Partial<SliceSettings> => ({ mapTop: slice().mapTop ?? null, under: slice().under, ...patch });
/** What a patch beside the height leaves of the floor followed. */
const beside = (patch: Partial<SliceSettings>) => put(alone(patch), theirs ? 'follow' : 'side');

/** The front of the map away, facing the one looking; the same again takes it back. */
export function toggleSide(): void {
  if (atEye()) return;
  if (slice().side) return beside({ side: undefined });
  const m = map();
  if (!engine || !m) return;
  const [x, y] = [engine.canvas.clientWidth / 2, engine.canvas.clientHeight / 2];
  // Through what the picture's middle shows, else the middle of the map.
  const look = engine.worldAt(x, y);
  const inside = look && look.x >= m.minX && look.x <= m.maxX && look.z >= m.minZ && look.z <= m.maxZ;
  // Up the picture is away, from above as from the side.
  const [near, far] = look ? [engine.planeAt(x, y + 20, look.y), engine.planeAt(x, y - 20, look.y)] : [null, null];
  const away = near && far ? { x: far.x - near.x, z: far.z - near.z } : engine.cameraPose().forward;
  beside({ side: sideFacing(away, inside ? look : { x: (m.minX + m.maxX) / 2, z: (m.minZ + m.maxZ) / 2 }) });
}

/** The side cut pushed by world units; away from the one it was made for is more. */
export function pushSide(by: number): void {
  const { side } = slice();
  const m = map();
  if (side && m && Number.isFinite(by)) beside({ side: pushed(side, by, m) });
}

/** Only a slab from the side cut on, so deep; null: everything behind it. */
export function slabDeep(deep: number | null): void {
  const { side } = slice();
  if (side) beside({ side: { ...side, deep: deep && deep > 0 ? deep : null } });
}

/** Box: the next drag on the map draws it; with one there it goes. */
export function toggleBox(): void {
  if (atEye()) return;
  if (slice().box) return beside({ box: undefined });
  useCut.setState((s) => ({ boxing: !s.boxing }));
}

export function setBox(box: BoxCut): void {
  useCut.setState({ boxing: false });
  beside({ box });
}

export function moveBox(dx: number, dz: number): void {
  const { box } = slice();
  if (box) beside({ box: movedBox(box, dx, dz) });
}

/** A box from two corners on the ground, never thinner than a door. */
export const boxBetween = (a: { x: number; z: number }, b: { x: number; z: number }): BoxCut => boxOf(a, b, useCut.getState().place?.unitsPerMetre ?? 1);

/** What the cut takes. Never neither: turning the last one off turns the other on. */
export function setTakes(what: 'map' | 'data'): void {
  const s = slice();
  const map = s.clipLevel ?? true;
  const next = what === 'map' ? { clipLevel: !map, clipHeat: s.clipHeat || map } : { clipHeat: !s.clipHeat, clipLevel: map || s.clipHeat };
  useStore.getState().patchSlice(next);
}

/** Follow my floor on or off. */
export function toggleFollowFloor(): void {
  const s = useCut.getState();
  if (following(s)) {
    save(false);
    useCut.setState({ follow: false });
    toast(t('docks.cut.followOff'), 'info', 2200, 'cut');
    return;
  }
  save(true);
  useCut.setState({ follow: true });
  if (s.followed === null) toast(t('docks.cut.followNobody'), 'info', 2600, 'cut');
  else refollow();
}
const save = (on: boolean) => {
  try {
    localStorage.setItem(KEY, on ? '1' : '0');
  } catch {
    // For this visit only.
  }
};
function refollow(): void {
  floor = noFollow();
  useCut.setState({ released: false, outside: false });
}

/**
 * One look at the followed player, each frame: the cut goes to the storey they are on (`src/cut/follow.ts` says when).
 * `y` is null while nobody is followed or they are not there. While they are out (`fell`) it stays where they fell:
 * it moves on with the camera, or when they are back.
 */
export function followLook(person: number | null, name: string | null, y: number | null, playhead: number, below = false, fell = false, outside = false): void {
  const s = useCut.getState();
  if (s.fell !== (fell && person === who && person !== null)) useCut.setState({ fell: !s.fell });
  if (person !== who) {
    passed = person !== null && who !== null;
    who = person;
    floor = noFollow();
    tunnel = { below: false, since: -Infinity, t: -Infinity };
    // Nobody followed any more: a cut that was only theirs goes with them.
    if (person === null && theirs && slice().enabled) useStore.getState().patchSlice({ enabled: false });
    theirs = false;
    useCut.setState({ followed: person === null ? null : (name ?? ''), released: false, fell: false, outside: false });
    return;
  }
  if (person === null || y === null || (fell && floor.at >= 0) || !s.place || !following(s) || atEye()) return;
  if (!s.place.storeys.length) {
    // A tunnel: in, after a moment there, the ground goes; out again, all of it is back.
    if (playhead < tunnel.t || playhead - tunnel.t > JUMP_S) tunnel = { below, since: -Infinity, t: playhead };
    else if (below !== tunnel.below) tunnel = { below, since: playhead, t: playhead };
    tunnel.t = playhead;
    const cut = slice();
    if (playhead - tunnel.since < WAIT_S || below === !!(cut.enabled && cut.under)) return;
    put(below ? UNDER : { enabled: false }, 'follow');
    toast(t('docks.cut.follows', { name: s.followed ?? '', storey: t(below ? 'docks.cut.under' : 'docks.cut.overground') }), 'info', 2200, 'cut');
    return;
  }
  const r = followStep(floor, s.place.storeys, y, playhead, s.place.unitsPerMetre, outside);
  floor = r.state;
  if (!r.changed) return;
  if (s.outside !== r.state.out) useCut.setState({ outside: r.state.out });
  if (r.state.out) {
    // On no storey: everything, and the caption says why.
    put({ enabled: false }, 'follow');
    passed = false;
    return;
  }
  put(toStoreys(s.place, r.state.at), 'follow');
  if (!r.jumped || passed) toast(t('docks.cut.follows', { name: s.followed ?? '', storey: storeyName(s.place.storeys[r.state.at], r.state.at) }), 'info', 2200, 'cut');
  passed = false;
}

// -------------------------------------------------------------------- words

/** A storey in words. */
export function storeyName(s: Storey, k: number): string {
  if (s.name) return s.name;
  if (s.guessed) return t('docks.cut.level', { n: num(k + 1, 0) });
  if (s.short === 'B') return t('docks.cut.basement');
  if (s.short === 'R') return t('docks.cut.roof');
  return /^\d+$/.test(s.short) ? t('docks.cut.floor', { n: s.short }) : s.short;
}

/** What is cut, in words: the band's name and its heights in metres, and the cuts from the side; the name alone for a cut along another axis. */
export function cutWords(place: CutPlace, s: SliceSettings): { name: string; metres: string } {
  const up = s.enabled ? heightWords(place, s) : { name: '', metres: '' };
  return { name: [up.name, s.side && t('docks.cut.sideCut'), s.box && t('docks.cut.box')].filter(Boolean).join(' + '), metres: up.metres };
}

function heightWords(place: CutPlace, s: SliceSettings): { name: string; metres: string } {
  const b = bandOf(s);
  if (s.enabled && s.under) return { name: t('docks.cut.under'), metres: '' };
  if (!b) return { name: t('docks.cut.slab'), metres: '' };
  const at = storeysOfBand(place, b);
  const lo = Math.max(b.lo, place.minY) / place.unitsPerMetre;
  const hi = Math.min(b.hi, place.maxY) / place.unitsPerMetre;
  const metres = t('docks.cut.metres', { from: num(lo, 1), to: num(hi, 1) });
  if (!at) return { name: t('docks.cut.band'), metres };
  const [a, z] = at;
  const first = storeyName(place.storeys[a], a);
  return { name: a === z ? first : t('docks.cut.storeys', { from: first, to: storeyName(place.storeys[z], z) }), metres };
}

/** For the tests: as at the start. */
export function forgetCuts(): void {
  last = null;
  floor = noFollow();
  who = null;
  passed = false;
  theirs = false;
  above = null;
  spots.list = [];
}
