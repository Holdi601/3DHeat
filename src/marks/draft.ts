/**
 * The marking tools at work: a press of the plain left button on the view
 * and what it makes - a freehand or highlighter line while the button is
 * held; a circle, a line or an arrow by a drag or by two clicks (the first
 * point, then the second, as on the tactics board); a pin with a few words
 * on a click; a mark erased on a click. The engine hands it only plain left
 * presses (`Engine.toolInput`), so the camera keeps every other input.
 *
 * A mark started on a unit is the unit's: its points are kept in the unit's
 * own frame (`frame.ts`) at the moment each was drawn, and follow the unit
 * from then on. A circle's middle on a unit makes a ring that goes with the
 * unit; a line's or an arrow's ends each go with the unit they are on (a
 * line between two units follows both). Elsewhere the mark lies on the
 * ground, the level's surface or the water.
 *
 * Pure: everything about the view comes through `MarkEnv`, so the tests run
 * it on made-up units.
 */

import { browserKey, useMarks, type MarkAnchor, type MarkShape, type MarkStroke } from '../session/marks';
import { toLocal, type UnitFrame, type V3 } from './frame';
import type { FrameOf } from './geometry';

export interface MarkEnv {
  /** The ground (level surface, water, the floor of the data) under a canvas point. */
  ground: (x: number, y: number) => V3 | null;
  /** What the pointer touches first, a unit's figure included; the ground where nothing else is. */
  surface: (x: number, y: number) => V3 | null;
  /** The unit (person id) whose figure is under a canvas point. */
  unitAt: (x: number, y: number) => number | null;
  /** A unit's frame now. */
  frame: FrameOf;
  /** The replay time now, and the match on show (`markMatchKey`). */
  time: () => number;
  match: () => string;
  author: () => string;
  /** The mark under a canvas point this viewer may erase. */
  markAt: (x: number, y: number) => string | null;
  /** A pin's words are asked for here (a click with the pin tool). */
  askPin: (x: number, y: number, at: V3, on: MarkAnchor | null) => void;
  /** The line being drawn, for the others in a session (`markLive.ts`); null when let go (`id` the mark made). */
  live?: (d: Draft | null, id: string | null) => void;
}

/** A mark being drawn. */
export interface Draft {
  shape: MarkShape;
  /** Its points in the world as drawn. */
  points: V3[];
  /** As `MarkStroke.on`. */
  on: (MarkAnchor | null)[];
  /** The unit it was started on, for the highlight. */
  unit: number | null;
  /** A shape waiting for its second click. */
  waiting: boolean;
  /** Where the press went down, canvas px. */
  down: { x: number; y: number };
  t: number;
}

/** A press that moved less than this, px, is a click. */
const CLICK_PX = 4;

let draft: Draft | null = null;
let pressed = false;

/** The mark being drawn now, or null. */
export function currentDraft(): Draft | null {
  return draft;
}

/** Drops the mark being drawn (Esc, the tool put down). True when there was one. */
export function cancelDraft(env?: Pick<MarkEnv, 'live'>): boolean {
  if (!draft) return false;
  draft = null;
  pressed = false;
  env?.live?.(null, null);
  return true;
}

/** Whether the tool in hand takes the plain left button now. */
export function toolWantsPress(): boolean {
  const s = useMarks.getState();
  return s.tool === 'pin' || s.tool === 'draw' || s.tool === 'erase';
}

/** A point under the pointer, and its anchor on `unit` (or the unit there when `unit` is undefined). */
function place(env: MarkEnv, x: number, y: number, unit: number | null | undefined, abs = false): { p: V3; a: MarkAnchor | null; unit: number | null } | null {
  const u = unit === undefined ? env.unitAt(x, y) : unit;
  const fr: UnitFrame | null = u !== null ? env.frame(u) : null;
  if (u !== null && fr) {
    const p = (unit === undefined || !abs ? env.surface(x, y) : null) ?? env.ground(x, y) ?? env.surface(x, y);
    if (!p) return null;
    return { p, a: { on: u, rel: toLocal(abs ? { ...fr, scale: 1 } : fr, p), ...(abs ? { abs: true } : {}) }, unit: u };
  }
  const p = env.ground(x, y);
  return p ? { p, a: null, unit: null } : null;
}

const freehand = (s: MarkShape) => s === 'pen' || s === 'highlight';

/** The second point of a shape at a canvas point, with its anchor. */
function second(env: MarkEnv, d: Draft, x: number, y: number): { p: V3; a: MarkAnchor | null } | null {
  if (d.shape === 'circle') {
    // A ring about a unit goes with it; its edge on the same unit grows with the figure, else keeps its true size.
    if (d.unit === null) {
      const p = env.ground(x, y);
      return p ? { p, a: null } : null;
    }
    const same = env.unitAt(x, y) === d.unit;
    return place(env, x, y, d.unit, !same);
  }
  return place(env, x, y, undefined);
}

function setSecond(d: Draft, s: { p: V3; a: MarkAnchor | null }): void {
  d.points[1] = s.p;
  d.on[1] = s.a;
}

/** The plain left button went down on the view. */
export function pressDown(env: MarkEnv, x: number, y: number): void {
  const st = useMarks.getState();
  pressed = true;
  if (st.tool === 'erase') {
    const id = env.markAt(x, y);
    if (id) st.remove(id);
    return;
  }
  if (st.tool === 'pin') return;
  if (st.tool !== 'draw') return;
  if (draft?.waiting) {
    // The second click of a shape: its end goes here.
    const s = second(env, draft, x, y);
    if (s) setSecond(draft, s);
    draft.waiting = false;
    draft.down = { x, y };
    return;
  }
  const at = place(env, x, y, undefined);
  if (!at) {
    pressed = false;
    return;
  }
  draft = { shape: st.shape, points: [at.p], on: [at.a], unit: at.unit, waiting: false, down: { x, y }, t: env.time() };
  env.live?.(draft, null);
}

/** The pointer moved with the button held. */
export function pressMove(env: MarkEnv, x: number, y: number): void {
  const d = draft;
  if (!d || !pressed) return;
  if (freehand(d.shape)) {
    const at = place(env, x, y, d.unit);
    if (!at) return;
    if (d.unit !== null) {
      // On a unit every point is in its frame; a moment the unit cannot be placed adds none.
      if (!at.a || !d.on[0]) return;
      d.on[0].rel.push(...at.a.rel);
    }
    d.points.push(at.p);
    env.live?.(d, null);
    return;
  }
  const s = second(env, d, x, y);
  if (s) setSecond(d, s);
  env.live?.(d, null);
}

/** The pointer moved with no button held: a shape waiting for its second click follows it. */
export function hoverMove(env: MarkEnv, x: number, y: number): void {
  const d = draft;
  if (!d || pressed || !d.waiting) return;
  const s = second(env, d, x, y);
  if (s) setSecond(d, s);
  env.live?.(d, null);
}

/** The button was let go: the mark is made (or a shape waits for its second click). Returns the new mark's id. */
export function pressUp(env: MarkEnv, x: number, y: number): string | null {
  const st = useMarks.getState();
  const was = pressed;
  pressed = false;
  if (!was) return null;
  if (st.tool === 'pin') {
    const at = place(env, x, y, undefined);
    if (at) env.askPin(x, y, at.p, at.a);
    return null;
  }
  const d = draft;
  if (!d || st.tool !== 'draw') return null;
  if (!freehand(d.shape) && d.points.length < 2) {
    // A click, not a drag: the second click puts the end.
    if (Math.hypot(x - d.down.x, y - d.down.y) <= CLICK_PX) {
      d.waiting = true;
      return null;
    }
    const s = second(env, d, x, y);
    if (s) setSecond(d, s);
  }
  return finish(env);
}

/** The mark being drawn goes into the marks; its id, or null when it was too small to keep. */
export function finish(env: MarkEnv): string | null {
  const d = draft;
  draft = null;
  pressed = false;
  if (!d || d.points.length < 2) {
    env.live?.(null, null);
    return null;
  }
  const st = useMarks.getState();
  const anchored = d.on.some((a) => a);
  const id = st.addStroke(d.points, env.author(), browserKey(), {
    shape: d.shape,
    ...(anchored ? { on: freehand(d.shape) ? [d.on[0]] : d.on.slice(0, 2) } : {}),
    match: env.match() || undefined,
    t: d.t,
  });
  env.live?.(null, id);
  return id;
}

/** The draft as a stroke, to be drawn like the finished ones. */
export function draftStroke(d: Draft, color: [number, number, number], width: number): MarkStroke {
  return { id: '~draft', points: d.points, color, width, author: '', key: '', created: 0, shape: d.shape, on: d.on.some((a) => a) ? d.on : undefined };
}
