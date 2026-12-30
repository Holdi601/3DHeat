/**
 * The globe's keys and mouse, the same as the other tabs' map views
 * (src/ui/shell/shortcuts.ts, scope `globe`): W A S D and the arrows move the
 * map, Space or E go up and Q down, Shift with the moving keys turns and tilts
 * instead (as Shift with a drag does), O looks straight down, I tilts into the
 * 3D view, R resets, F flies to the heat, Shift+F shows the whole earth, K
 * plays and pauses the recording.
 *
 * Pure: the view (src/ui/globe/GlobeView.tsx) keeps the held keys and calls
 * `heldStep` each frame, so a held key moves the camera smoothly at the same
 * speed whatever the key repeat rate.
 */

import { OBLIQUE_TILT, orbitBy, panBy, withTilt, zoomBy, type GlobeCamera } from './camera';
import type { Ellipsoid } from './geodesy';

const FORWARD = ['KeyW', 'ArrowUp'];
const BACK = ['KeyS', 'ArrowDown'];
const LEFT = ['KeyA', 'ArrowLeft'];
const RIGHT = ['KeyD', 'ArrowRight'];
const UP = ['Space', 'KeyE'];
const DOWN = ['KeyQ'];

/** The key codes the globe flies with while held. */
export const HELD_CODES = new Set([...FORWARD, ...BACK, ...LEFT, ...RIGHT, ...UP, ...DOWN]);

/** Those of them that only go up and down. */
export const LIFT_KEYS = new Set([...UP, ...DOWN]);

/** A view height's worth of map a second, held. */
const PAN_SCREENS_PER_S = 0.9;
/** Radians a second, held with Shift. */
const TURN_PER_S = Math.PI / 2;
const TILT_PER_S = Math.PI / 4;
/** Zoom per second held: e to this power (about 4.5 times). */
const ZOOM_PER_S = 1.5;

const any = (held: ReadonlySet<string>, codes: string[]) => codes.some((c) => held.has(c));
const axis = (held: ReadonlySet<string>, plus: string[], minus: string[]) => (any(held, plus) ? 1 : 0) - (any(held, minus) ? 1 : 0);

/**
 * The camera after `dt` seconds of the held keys. `viewHeight` in CSS pixels
 * (the pan speed is a share of the view), `pixelScale` as for `panBy`.
 */
export function heldStep(el: Ellipsoid, cam: GlobeCamera, held: ReadonlySet<string>, shift: boolean, dt: number, viewHeight: number, pixelScale: number): GlobeCamera {
  if (dt <= 0 || !held.size) return cam;
  const fwd = axis(held, FORWARD, BACK);
  const side = axis(held, RIGHT, LEFT);
  const lift = axis(held, UP, DOWN);
  let c = cam;
  if (shift) {
    // Shift turns the move into a turn and a tilt, as Shift does to a drag: W tips towards the horizon.
    if (side || fwd) c = orbitBy(c, side * TURN_PER_S * dt, fwd * TILT_PER_S * dt);
  } else if (side || fwd) {
    const px = PAN_SCREENS_PER_S * viewHeight * dt;
    // Pressing W moves the view forward: the ground comes towards the viewer, as dragging it down does.
    c = panBy(el, c, -side * px, fwd * px, pixelScale);
  }
  if (lift) c = zoomBy(el, c, Math.exp(lift * ZOOM_PER_S * dt));
  return c;
}

/** What a single key press does on the globe, or null when it is not one of the globe's. */
export type GlobeKeyAction = 'top' | 'oblique' | 'reset' | 'frameHeat' | 'earth' | 'zoomIn' | 'zoomOut' | 'play';

export function keyAction(e: Pick<KeyboardEvent, 'code' | 'key' | 'shiftKey'>): GlobeKeyAction | null {
  if (e.code === 'KeyO' && !e.shiftKey) return 'top';
  if (e.code === 'KeyI' && !e.shiftKey) return 'oblique';
  if (e.code === 'KeyR' && !e.shiftKey) return 'reset';
  if (e.code === 'KeyF') return e.shiftKey ? 'earth' : 'frameHeat';
  if (e.code === 'KeyK' && !e.shiftKey) return 'play';
  if (e.key === '+' || e.code === 'Equal' || e.code === 'NumpadAdd') return 'zoomIn';
  if (e.key === '-' || e.code === 'Minus' || e.code === 'NumpadSubtract') return 'zoomOut';
  return null;
}

/** The tilt a look asks for when nothing else was asked: tilted where there are heights to see, straight down on the flat map. */
export const tiltForLook = (look: 'map' | 'buildings' | 'terrain') => (look === 'map' ? 0 : OBLIQUE_TILT);

/** The camera after a view key: O straight down north up, I tilted, R north up at the look's tilt. */
export function viewKey(cam: GlobeCamera, action: 'top' | 'oblique' | 'reset', look: 'map' | 'buildings' | 'terrain'): GlobeCamera {
  if (action === 'top') return { ...cam, heading: 0, tilt: 0 };
  if (action === 'oblique') return withTilt(cam, OBLIQUE_TILT);
  return { ...withTilt(cam, tiltForLook(look)), heading: 0 };
}
