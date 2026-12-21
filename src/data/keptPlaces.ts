/**
 * What somebody kept in a world that has been turned since (`frames.ts`):
 * views, camera paths, bookmarks, volumes and their signs, marks, notes and
 * plans, made while a game's levels and tables were drawn in mirror image.
 * They are put where they were meant: a door stays the same door, and what
 * was on a figure's right is on its left, as the level now is.
 *
 * Pure. Each kept thing carries the mark (`FRAME_MARK`) once it is made or
 * turned here; what decides which are turned is said where they are read.
 */

import type { SavedPath } from '../render/pathLibrary';
import type { ViewState } from '../state/savedViews';
import type { SliceSettings } from '../state/store';
import type { MarkAnchor, MarkPin, MarkStroke, MarksState } from '../session/marks';
import type { Anchor } from '../notes/anchors';
import type { NotesBook } from '../notes/model';
import type { Plan, PlanFigure, PlanKey, TrackChannel, Vec3 } from '../tactics/plan';
import type { Bookmark } from '../ui/replay/bookmarks';
import type { Sign } from '../volumes/signs/sign';
import { volumeBounds, type Volume, type VolumeShape } from '../volumes/volume';
import { FRAME_MARK, planGame, turned } from './frames';

const neg = (v: number) => 0 - v;
const at = <P extends { z: number }>(p: P): P => ({ ...p, z: neg(p.z) });

/** An angle about up whose forward is (sin, 0, -cos) or (sin, 0, cos), radians: north and south change places. */
function about(yaw: number): number {
  const a = Math.PI - yaw;
  return a > Math.PI ? a - 2 * Math.PI : a;
}

export function turnedShape(s: VolumeShape): VolumeShape {
  switch (s.kind) {
    case 'box':
      return { ...s, center: turned(s.center), yaw: neg(s.yaw), pitch: neg(s.pitch) };
    case 'sphere':
      return { ...s, center: turned(s.center) };
    case 'cylinder':
      return { ...s, z: neg(s.z) };
    case 'prism':
      // Round the other way now, so the corners in the other order go round as they did.
      return { ...s, points: s.points.map(([x, z]) => [x, neg(z)] as (typeof s.points)[number]).reverse() };
  }
}

export const turnedVolume = (v: Volume): Volume => ({ ...v, shape: turnedShape(v.shape) });

/** Signs on volumes already turned: a board hangs from the volume's corner at its least z, which is another one now. */
export function turnedSigns(signs: readonly Sign[], volumes: readonly Volume[]): Sign[] {
  return signs.map((s) => {
    const v = volumes.find((x) => x.id === s.volumeId);
    const b = v ? volumeBounds(v) : null;
    const depth = b ? b.max[2] - b.min[2] : 0;
    return { ...s, yaw: about(s.yaw), offset: [s.offset[0], s.offset[1], depth - s.offset[2]] as Sign['offset'] };
  });
}

export function turnedSlice(s: SliceSettings): SliceSettings {
  const out = { ...s };
  if (s.axis === 'z') out.center = neg(s.center);
  if (s.side) out.side = at(s.side);
  if (s.box) out.box = { ...s.box, minZ: neg(s.box.maxZ), maxZ: neg(s.box.minZ) };
  return out;
}

export function turnedView(v: ViewState): ViewState {
  const list = v.volumes.list.map(turnedVolume);
  return {
    ...v,
    frame: FRAME_MARK,
    camera: { ...v.camera, position: at(v.camera.position), forward: at(v.camera.forward) },
    ...(v.slice ? { slice: turnedSlice(v.slice) } : {}),
    volumes: { ...v.volumes, list },
    ...(Array.isArray(v.signs) ? { signs: turnedSigns(v.signs, list) } : {}),
  };
}

/** A camera path: its yaw in degrees, 0 looking along -z, unwrapped from key to key (so it is not wrapped here either). */
export function turnedPath(p: SavedPath): SavedPath {
  return { ...p, frame: FRAME_MARK, keys: p.keys.map((k) => ({ ...at(k), yaw: 180 - k.yaw })) };
}

export function turnedBookmark(b: Bookmark): Bookmark {
  return { ...b, frame: FRAME_MARK, camera: { p: turned(b.camera.p), f: turned(b.camera.f) } };
}

/** A mark's points on a unit: [ahead, above, right] each. */
function turnedAnchor<A extends MarkAnchor | null>(a: A): A {
  return a ? { ...a, rel: a.rel.map((v, i) => (i % 3 === 2 ? neg(v) : v)) } : a;
}

const turnedPin = (p: MarkPin): MarkPin => ({ ...p, at: at(p.at), ...(p.on ? { on: turnedAnchor(p.on) } : {}) });
const turnedStroke = (s: MarkStroke): MarkStroke => ({ ...s, points: s.points.map(at), ...(s.on ? { on: s.on.map(turnedAnchor) } : {}) });

/** Marks made on data whose fingerprint was `was` then and is `now` today, turned and tied to it; the same object where there is none. */
export function turnedMarksOf(m: MarksState, was: string, now: string): MarksState {
  let any = false;
  const own = <M extends MarkPin | MarkStroke>(turn: (x: M) => M) => (x: M): M => {
    const [key, session] = (x.match ?? '').split('#');
    if (key !== was) return x;
    any = true;
    return { ...turn(x), match: session === undefined ? now : `${now}#${session}` };
  };
  const pins = m.pins.map(own(turnedPin));
  const strokes = m.strokes.map(own(turnedStroke));
  return any ? { ...m, pins, strokes } : m;
}

/** The marks tied to no match (made on a level alone), turned: the others are when their data is loaded (`turnedMarksOf`). */
export function turnedMarks(m: MarksState): MarksState {
  return { ...m, pins: m.pins.map((p) => (p.match ? p : turnedPin(p))), strokes: m.strokes.map((s) => (s.match ? s : turnedStroke(s))) };
}

/** A note's anchor. A view or a plan in one says for itself which way round it is. */
export function turnedNoteAnchor(a: Anchor): Anchor {
  switch (a.kind) {
    case 'row':
    case 'event':
      return { ...a, sig: at(a.sig) };
    case 'place':
      return { ...a, point: at(a.point), ...(a.volume ? { volume: { ...a.volume, shape: turnedVolume(a.volume.shape) } } : {}) };
    case 'heat':
      return { ...a, point: at(a.point) };
    case 'insight':
      return a.place ? { ...a, place: at(a.place) } : a;
    default:
      return a;
  }
}

/** A notes book with every anchor on data whose fingerprint was `was` turned and tied to `now`; the same object where there is none. */
export function turnedNotes(b: NotesBook, was: string, now: string): NotesBook {
  let any = false;
  const own = (a: Anchor): Anchor => {
    if (!('data' in a) || a.data?.key !== was) return a;
    any = true;
    return { ...turnedNoteAnchor(a), data: { ...a.data, key: now } } as Anchor;
  };
  const notes = b.notes.map((n) => {
    const anchor = own(n.anchor);
    return anchor === n.anchor ? n : { ...n, anchor };
  });
  const docs = b.docs.map((d) => {
    const blocks = { ...d.blocks };
    let changed = false;
    for (const [id, x] of Object.entries(blocks)) {
      if (!('anchor' in x) || !x.anchor) continue;
      const anchor = own(x.anchor);
      if (anchor === x.anchor) continue;
      blocks[id] = { ...x, anchor };
      changed = true;
    }
    return changed ? { ...d, blocks } : d;
  });
  return any ? { ...b, notes, docs } : b;
}

/** Channels counted to the right of the figure's own forward. */
const SIDEWAYS: TrackChannel[] = ['turret', 'viewYaw', 'sensorYaw'];

function turnedKey(k: PlanKey): PlanKey {
  return { ...at(k), yaw: about(k.yaw), ...(k.roll !== undefined ? { roll: neg(k.roll) } : {}) };
}

function turnedFigure(f: PlanFigure): PlanFigure {
  const out: PlanFigure = { ...f, keys: Object.fromEntries(Object.entries(f.keys).map(([s, k]) => [s, turnedKey(k)])) };
  if (f.aims) out.aims = f.aims.map((a) => (a.at ? { ...a, at: at(a.at) } : a));
  if (f.tracks) {
    out.tracks = { ...f.tracks };
    for (const c of SIDEWAYS) if (f.tracks[c]) out.tracks[c] = f.tracks[c]!.map((k) => ({ ...k, v: neg(k.v) }));
  }
  return out;
}

export function turnedPlan(p: Plan): Plan {
  const all = (xs: Vec3[]) => xs.map(at);
  return {
    ...p,
    frame: FRAME_MARK,
    figures: p.figures.map(turnedFigure),
    arrows: p.arrows.map((a) => ({ ...a, points: all(a.points), ...(a.legs ? { legs: a.legs.map(all) } : {}) })),
    areas: p.areas.map((a) => ({ ...a, centre: at(a.centre) })),
    notes: p.notes.map((n) => ({ ...n, at: at(n.at) })),
    drawings: p.drawings.map((d) => ({ ...d, points: all(d.points) })),
    tasks: p.tasks.map((t) => ({ ...t, ...(t.points ? { points: all(t.points) } : {}), ...(t.bearing !== undefined ? { bearing: about(t.bearing) } : {}) })),
  };
}

type Doc = { meta: Record<string, unknown>; colls: Record<string, Record<string, unknown>[]> };

/**
 * The shared layers of a session saved before the mark was written. The board
 * says for itself which game it is of; the marks, volumes, signs and
 * bookmarks are turned where the session was on such a game (`mirrored`).
 * Marks and notes on data follow as it is loaded (`state/sceneFrame.ts`).
 */
export function turnedDocs(docs: Record<string, Doc>, mirrored: boolean): Record<string, Doc> {
  const out = { ...docs };
  const board = docs.tactics;
  if (board && board.meta.frame !== FRAME_MARK && planGame(board.meta)) {
    const plan = turnedPlan({ figures: [], arrows: [], areas: [], notes: [], drawings: [], tasks: [], ...board.meta, ...board.colls } as unknown as Plan) as unknown as Record<string, unknown>;
    out.tactics = {
      meta: { ...board.meta, frame: FRAME_MARK },
      colls: Object.fromEntries(Object.keys(board.colls).map((k) => [k, plan[k] as Record<string, unknown>[]])),
    };
  }
  if (!mirrored) return out;
  const set = (key: string, colls: Record<string, readonly object[]>) => {
    out[key] = { ...docs[key], colls: { ...docs[key].colls, ...(colls as Doc['colls']) } };
  };
  const coll = <T>(key: string, name: string) => (docs[key]?.colls[name] ?? []) as unknown as T[];
  if (docs.marks) {
    const m = turnedMarks({ pins: coll('marks', 'pins'), strokes: coll('marks', 'strokes') });
    set('marks', { pins: m.pins, strokes: m.strokes });
  }
  const volumes = coll<Volume>('volumes', 'volumes').filter((v) => v.shape).map(turnedVolume);
  if (docs.volumes) set('volumes', { volumes });
  if (docs.signs) set('signs', { signs: turnedSigns(coll('signs', 'signs'), volumes) });
  if (docs.bookmarks) set('bookmarks', { bookmarks: coll<Bookmark>('bookmarks', 'bookmarks').map((b) => (b.frame === FRAME_MARK || !b.camera ? b : turnedBookmark(b))) });
  return out;
}
