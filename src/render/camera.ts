import { Euler, Matrix4, OrthographicCamera, PerspectiveCamera, Vector3 } from 'three';
import type { Bounds } from '../state/types';
import { boundsCenter, boundsRadius } from '../state/types';
import {
  DEFAULT_GAMEPAD,
  GamepadReader,
  type GamepadInput,
  type GamepadSettings,
} from './gamepad';
import { t } from '../i18n';
import { typing, viewHasKeys } from '../ui/viewKeys';
import { codesOf } from '../ui/shell/shortcuts';
import { inks } from '../marks/ink';


/** What covers the view's left edge when framing: its share of the view's width, and the view's width over its height. */
export interface FrameInset {
  left: number;
  aspect: number;
}
export type Projection = 'perspective' | 'orthographic';

/**
 * The pitch that makes a parallel projection *isometric*.
 *
 * `atan(1/sqrt(2))`, about 35.264°. At exactly this angle the three world axes
 * project to equal lengths 120° apart, which is what makes a cube's three visible
 * faces identical and lets you read distances off any of them. Any other angle is
 * an axonometric view that merely looks isometric.
 */
export const ISOMETRIC_PITCH = -(Math.atan(1 / Math.SQRT2) * 180) / Math.PI;

/**
 * Slowest the camera will fly, in world units per second.
 *
 * Two centimetres a second. Deliberately far below anything useful for covering
 * ground, because the thing it is for is holding still against a wall or a
 * doorway to read the heat behind it, where the useful speed is barely a speed
 * at all.
 */
export const MIN_FLY_SPEED = 0.02;
/**
 * Fly speed multiplier per Ctrl+wheel notch. Half again, which crosses the
 * range from a freshly framed map down to walking pace in about twenty notches.
 * See the wheel handler.
 */
export const WHEEL_PER_NOTCH = 1.5;
/**
 * Distance to the point under the pointer per wheel notch in perspective: a
 * fifth closer a notch in, a quarter further a notch out, so a battle framed
 * from kilometres comes down to a single vehicle in about twenty notches.
 */
export const ZOOM_PER_NOTCH = 1.25;
/** Nearest the wheel brings the camera to the point under the pointer, in world units. */
export const MIN_ZOOM_DISTANCE = 0.25;

/**
 * What the mouse wheel does in perspective: zoom toward the pointer (the
 * default, as in map and 3D tools), or tune the fly speed (as the games'
 * free cameras do). Ctrl (held on the keyboard) with the wheel does the other.
 * Shift and Alt never change what the wheel does: they are the fly keys' fast
 * and slow, held while flying, and a zoom made with one of them held turned
 * into a speed change (user 2026-12-20: "the wheel zooms and changes the
 * speed").
 */
export type WheelAction = 'zoom' | 'speed';
/**
 * Parallel-view zoom per wheel notch: a quarter, so a whole map comes down to
 * a building in about fifteen notches.
 */
export const ORTHO_ZOOM_PER_NOTCH = 1.25;
/**
 * Pan speed in a parallel view, in view heights per second: the picture moves
 * at the same pace on screen however far it is zoomed, where the fly speed (a
 * world speed) crawled across a whole map and leapt across a room.
 */
export const ORTHO_PAN_PER_SECOND = 0.6;

/** The key besides Q that flies the camera down: left Ctrl (default), Z, or none. */
export type DescendKey = 'ctrl' | 'z' | 'none';

/** When a camera was last flown (a movement key held, a drag), `performance.now()` ms. */
let flownAt = -Infinity;

/**
 * Whether a camera is being flown, or was within `within` ms: the page asks
 * before closing then (ui/browserKeys.ts), as Ctrl+W is a fly key to the hand.
 */
export function cameraFlying(now = performance.now(), within = 3000): boolean {
  return now - flownAt < within;
}

/** When the person last moved the camera by any input (keys, drag, wheel, touch, double click), `performance.now()` ms. */
let inputAt = -Infinity;

/**
 * When the person last moved the camera themselves: a session's follow lets go when they do
 * (`session/followFree.ts`), whatever else moved it (a follow, a caster, a load framing the data) does not count.
 */
export function cameraInputAt(): number {
  return Math.max(inputAt, flownAt);
}

/**
 * When the person's hand last actually moved or turned the camera (`performance.now()` ms): a fly key, a drag that
 * moved, the wheel, a touch that moved, a double click's glide, the pad. A click that only picks (button down and up
 * without moving) does not count. A session's follow of someone else's camera lets go at once on it
 * (`session/followFree.ts`): any camera input takes the camera back (user test 2026-12-12, S5).
 */
let handAt = -Infinity;
export function cameraHandAt(): number {
  return handAt;
}
/** Marks the camera as moved by the hand now (also for tests and the probes). */
export function markCameraHand(at = performance.now()): void {
  if (at > handAt) handAt = at;
}

/** The flying keys, from the shortcut table (ui/shell/shortcuts.ts, scope `camera`). */
const KEYS = {
  forward: codesOf('forward'),
  back: codesOf('back'),
  left: codesOf('left'),
  right: codesOf('right'),
  up: codesOf('up'),
  down: codesOf('down'),
  // The down key the View panel picks: Z, or left Ctrl.
  downZ: codesOf('downAlt').filter((c) => c.startsWith('Key')),
  downCtrl: codesOf('downAlt').filter((c) => c.startsWith('Control')),
  boost: codesOf('boost'),
  slow: codesOf('slow'),
};

/** The keys that fly the camera, for "is the camera being flown". */
const FLY_KEYS = new Set(Object.values(KEYS).flat());

export interface ViewPreset {
  /** Degrees. */
  yaw: number;
  pitch: number;
  /**
   * Projection this view is meaningful in, or null to keep the current one.
   *
   * Isometric and the axis-aligned elevations are *parallel* projections by
   * definition — under perspective a "top view" still converges toward a vanishing
   * point, so equal areas do not read as equal and the view stops answering the
   * question it exists to answer. Those presets therefore switch to orthographic
   * rather than leaving it to the user to notice.
   */
  projection: Projection | null;
  title: string;
  /** Grouping for the UI. */
  group: 'iso' | 'ortho' | 'free';
}

/**
 * Preset viewpoints.
 *
 * The four isometric corners exist because which one you want depends on where
 * the interesting geometry faces; a single "Iso" hides half of any map behind
 * whatever happens to be nearer the camera.
 */
export const VIEW_PRESETS: Record<string, ViewPreset> = {
  'Iso NE': {
    yaw: -45,
    pitch: ISOMETRIC_PITCH,
    projection: 'orthographic',
    get title() {
      return t('render.camera.preset.isoNE.title');
    },
    group: 'iso',
  },
  'Iso NW': {
    yaw: 45,
    pitch: ISOMETRIC_PITCH,
    projection: 'orthographic',
    get title() {
      return t('render.camera.preset.isoNW.title');
    },
    group: 'iso',
  },
  'Iso SE': {
    yaw: -135,
    pitch: ISOMETRIC_PITCH,
    projection: 'orthographic',
    get title() {
      return t('render.camera.preset.isoSE.title');
    },
    group: 'iso',
  },
  'Iso SW': {
    yaw: 135,
    pitch: ISOMETRIC_PITCH,
    projection: 'orthographic',
    get title() {
      return t('render.camera.preset.isoSW.title');
    },
    group: 'iso',
  },
  Top: {
    yaw: 0,
    pitch: -89.9,
    projection: 'orthographic',
    get title() {
      return t('render.camera.preset.top.title');
    },
    group: 'ortho',
  },
  Bottom: {
    yaw: 0,
    pitch: 89.9,
    projection: 'orthographic',
    get title() {
      return t('render.camera.preset.bottom.title');
    },
    group: 'ortho',
  },
  Front: {
    yaw: 0,
    pitch: 0,
    projection: 'orthographic',
    get title() {
      return t('render.camera.preset.front.title');
    },
    group: 'ortho',
  },
  Back: {
    yaw: 180,
    pitch: 0,
    projection: 'orthographic',
    get title() {
      return t('render.camera.preset.back.title');
    },
    group: 'ortho',
  },
  Left: {
    yaw: -90,
    pitch: 0,
    projection: 'orthographic',
    get title() {
      return t('render.camera.preset.left.title');
    },
    group: 'ortho',
  },
  Right: {
    yaw: 90,
    pitch: 0,
    projection: 'orthographic',
    get title() {
      return t('render.camera.preset.right.title');
    },
    group: 'ortho',
  },
  Perspective: {
    yaw: -35,
    pitch: -28,
    projection: 'perspective',
    get title() {
      return t('render.camera.preset.perspective.title');
    },
    group: 'free',
  },
};

/**
 * Free-fly camera. World space is Y-up; the dataset's own up axis is remapped
 * during ingest so the renderer never has to think about it.
 *
 * Owns its own transform rather than reading it from the store, because it
 * updates every frame from raw input and pushing that through React would cost
 * more than the rest of the frame.
 */
/** Space let go within this time is a tap. */
export const SPACE_TAP_MS = 220;

export class FlyCamera {
  private readonly perspective = new PerspectiveCamera(65, 1, 0.5, 40_000);
  private readonly orthographic = new OrthographicCamera(-1, 1, 1, -1, 0.5, 40_000);
  /**
   * Which projection the frame should use.
   *
   * Orthographic matters for map heatmaps specifically: under perspective, two
   * hotspots of equal density look different sizes depending on where they are
   * in the frame, which is exactly the comparison the view exists to support.
   */
  projection: Projection = 'perspective';
  /** World-units of vertical extent covered in orthographic mode. */
  orthoHeight = 1000;

  /** The camera the renderer should read matrices from. */
  get camera(): PerspectiveCamera | OrthographicCamera {
    return this.projection === 'orthographic' ? this.orthographic : this.perspective;
  }

  position = new Vector3(0, 200, 400);
  /** Radians. 0 looks down -Z. */
  yaw = 0;
  /** Radians. Positive looks up. Clamped just shy of the poles. */
  pitch = -0.35;
  /**
   * Radians about the view axis, positive counter-clockwise. 0 for every
   * camera but the replay's cockpit and fixed views, which roll with the unit.
   */
  roll = 0;

  speed = 120;
  private readonly keys = new Set<string>();
  private readonly deltas = new MouseDeltaFilter();
  private pointerLocked = false;
  private dragging = false;
  /** Set whenever the view changed enough to invalidate progressive accumulation. */
  moved = true;

  /** Gamepad support: poll-only, so it is read from the frame loop. */
  private readonly pad = new GamepadReader();
  gamepad: GamepadSettings = { ...DEFAULT_GAMEPAD };
  /** Last pad state, for the UI to show what is connected and being read. */
  padState: GamepadInput = {
    connected: false,
    id: null,
    strafe: 0,
    forward: 0,
    rise: 0,
    yawDelta: 0,
    pitchDelta: 0,
    speedScale: 1,
    framePressed: false,
    zoom: 0,
  };
  /** Set when the pad asks to frame the data; the engine consumes and clears it. */
  frameRequested = false;

  /**
   * The perspective pose to return to when leaving a parallel projection.
   *
   * Null until perspective has been left once. Restoring it is what makes the iso
   * views feel like a temporary look rather than a mode you have to fly back out
   * of by hand.
   */
  private savedPerspective: {
    position: Vector3;
    yaw: number;
    pitch: number;
    speed: number;
  } | null = null;

  /** The last pose with every number finite, for `update` to fall back to. */
  private readonly good = { position: new Vector3(0, 200, 400), yaw: 0, pitch: -0.35, roll: 0, orthoHeight: 1000 };
  private readonly euler = new Euler(0, 0, 0, 'YXZ');
  private readonly tmp = new Vector3();
  private readonly tmp2 = new Vector3();
  private readonly lastViewProj = new Matrix4();
  private readonly viewProjScratch = new Matrix4();

  /** Presses another tool takes (the board's box select); true leaves the camera still. */
  pressFilter: ((e: MouseEvent) => boolean) | null = null;
  /** A tool has the one pen or finger down (marks/ink.ts): its drag draws, the camera stays. Two fingers move the map whatever this says. */
  inkFilter: (() => boolean) | null = null;
  /** The pad's sticks pick on the quick wheel (ui/shell/RadialWheel.tsx): they fly nothing meanwhile. */
  padPaused = false;
  /** What the wheel does in perspective (`WheelAction`); Ctrl (held) does the other. */
  wheelAction: WheelAction = 'zoom';
  /** When the wheel last set the fly speed (performance.now), 0 for never: the speed readout lights up a moment. */
  speedSetAt = 0;
  /**
   * How far from the camera what lies under a canvas point (CSS pixels) is,
   * or null for nothing there: what the wheel zooms toward. Set by the engine,
   * which knows the level and the data; without it the focus distance stands in.
   */
  depthAt: ((cssX: number, cssY: number) => number | null) | null = null;

  /** What a tap of Space does (the docks: play and pause); held longer than a tap it flies up. Null: it flies up at once. */
  spaceTap: (() => void) | null = null;
  /** Space went down and is not yet known to be a tap or a hold. */
  private spaceWaits = 0;

  attach(canvas: HTMLCanvasElement): () => void {
    this.canvas = canvas;
    const onKeyDown = (e: KeyboardEvent) => {
      // Whether Ctrl is down on the keyboard, wherever the focus is: a pinch's
      // wheel events say Ctrl too, with no key pressed (`onWheel`).
      if (e.key === 'Control') this.ctrlHeld = true;
      // The keys fly only the view that has them: never while typing, and only
      // with the canvas focused (ui/viewKeys.ts) - or held by a drag over it.
      if (typing(e) || (!this.dragging && !viewHasKeys())) return;
      // Ctrl (or Cmd) with a letter is a command (Ctrl+A selects all, Ctrl+D
      // duplicates), never also a flight: it flew a step along as well. Only
      // where the View panel made left Ctrl the down key does Ctrl fly along.
      if ((e.ctrlKey || e.metaKey) && e.key !== 'Control' && e.key !== 'Meta' && this.descendKey !== 'ctrl') return;
      if (e.code === 'Space' && this.spaceTap) {
        e.preventDefault();
        if (!e.repeat && !this.spaceWaits)
          this.spaceWaits = window.setTimeout(() => {
            this.spaceWaits = 0;
            this.keys.add('Space');
            flownAt = performance.now();
          }, SPACE_TAP_MS);
        return;
      }
      this.keys.add(e.code);
      if (FLY_KEYS.has(e.code)) flownAt = performance.now();
      // Don't let space scroll the page while flying.
      if (e.code === 'Space') e.preventDefault();
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Control') this.ctrlHeld = false;
      if (e.code === 'Space' && this.spaceWaits) {
        window.clearTimeout(this.spaceWaits);
        this.spaceWaits = 0;
        this.spaceTap?.();
      }
      this.keys.delete(e.code);
    };
    const onBlur = () => {
      window.clearTimeout(this.spaceWaits);
      this.spaceWaits = 0;
      this.keys.clear();
      this.ctrlHeld = false;
    };

    let lastX = 0;
    let lastY = 0;
    /** What the held button does: look (perspective), or in a parallel view pan or turn. */
    let drag: 'look' | 'pan' | 'turn' = 'look';
    /** A touch is down or just was: the mouse events the browser makes from a tap pick, they do not drag. */
    let touchedAt = -Infinity;
    const onMouseDown = (e: MouseEvent) => {
      if (this.pressFilter?.(e)) return;
      if (performance.now() - touchedAt < 800) return;
      // A parallel view is a map: the left (or middle) button drags the ground
      // under the pointer along with it, the right turns the view about the
      // middle of the picture - and neither tilts it, so an isometric view stays
      // isometric. Dragging in it used to turn the camera in place, which
      // swung the map off the screen and tipped the isometric angle.
      const parallel = this.projection === 'orthographic' && !this.followHeld;
      if (parallel && (e.button === 0 || e.button === 1)) {
        if (e.button === 1) e.preventDefault();
        this.dragging = true;
        drag = 'pan';
        lastX = e.clientX;
        lastY = e.clientY;
        this.glide = null;
        return;
      }
      if (e.button === 0 || e.button === 2) {
        this.dragging = true;
        drag = this.projection === 'orthographic' ? 'turn' : 'look';
        lastX = e.clientX;
        lastY = e.clientY;
        this.glide = null;
        this.deltas.reset();
        // Chromium answers with a promise, and refuses - rejects - when clicks
        // come faster than it allows locks. Dragging then works unlocked, so a
        // refusal is nothing to report.
        //
        // Raw (unadjusted) movement where the browser has it: on Windows the
        // accelerated deltas under a lock are where the spikes come from that
        // threw the view up into the sky (`MouseDeltaFilter`). A browser that
        // does not know the option rejects it, and is asked again without.
        const request = (opts?: { unadjustedMovement: boolean }) =>
          (canvas.requestPointerLock as (o?: { unadjustedMovement: boolean }) => unknown)?.call(canvas, opts);
        const lock = request({ unadjustedMovement: true });
        if (lock instanceof Promise) {
          lock.catch((err: unknown) => {
            if ((err as { name?: string })?.name !== 'NotSupportedError' || !this.dragging) return;
            const again = request();
            if (again instanceof Promise) again.catch(() => undefined);
          });
        }
      }
    };
    const onMouseUp = () => {
      this.dragging = false;
      if (this.pointerLocked) document.exitPointerLock?.();
    };
    const onPointerLockChange = () => {
      this.pointerLocked = document.pointerLockElement === canvas;
      // The first locked event can carry the jump from where the pointer was to
      // where the lock parks it; it is not a movement of the hand.
      this.deltas.reset(this.pointerLocked);
      if (!this.pointerLocked) this.dragging = false;
      // The lock is granted asynchronously, so on a quick click it can arrive
      // after the button has already come up - and the release on mouse-up,
      // having found no lock yet, did nothing. Left alone, the pointer then
      // stays locked and frozen where the click was: the next click lands
      // there too, which is a click on the wrong thing once clicks pick.
      else if (!this.dragging) document.exitPointerLock?.();
    };
    const onMouseMove = (e: MouseEvent) => {
      // A held button is the gate, not the pointer lock. The lock is requested on
      // mouse-down and released on mouse-up, but `pointerlockchange` arrives
      // asynchronously — so for a moment after the button comes up the lock is
      // still reported as held, and gating on it instead means the camera keeps
      // spinning with the mouse after the drag has ended.
      if (!this.dragging) return;
      // Under pointer lock there are no meaningful client coordinates, so
      // movement deltas are the only signal. Dragging without the lock — which is
      // what happens when the browser refuses it — has to track client
      // coordinates instead, because `movementX` is not dependable there.
      //
      // Locked is what the document says now, not only what `pointerlockchange` said: the lock is granted (and the
      // pointer's client coordinates frozen) before that event comes, and a drag in between moved nothing at all -
      // not the camera, and not a session's follow, which lets go on the hand's input (S5; 2026-12-13, a member
      // of an app-hosted session whose event never came while it dragged).
      const locked = this.pointerLocked || (typeof document !== 'undefined' && document.pointerLockElement === canvas);
      let dx: number;
      let dy: number;
      if (locked) {
        dx = e.movementX;
        dy = e.movementY;
      } else {
        dx = e.clientX - lastX;
        dy = e.clientY - lastY;
      }
      lastX = e.clientX;
      lastY = e.clientY;
      if (dx === 0 && dy === 0) return;
      handAt = performance.now();
      if (drag === 'pan') {
        this.panOrthoPixels(dx, dy, canvas.clientHeight);
        return;
      }
      // A finite, plausible movement only: see `MouseDeltaFilter`.
      if (!this.deltas.accept(dx, dy, e.timeStamp)) return;
      const s = 0.0022;
      if (drag === 'turn') {
        this.turnOrtho(-dx * s);
        return;
      }
      this.yaw -= dx * s;
      this.pitch -= dy * s * (this.invertY ? -1 : 1);
      const lim = Math.PI / 2 - 1e-3;
      this.pitch = Math.max(-lim, Math.min(lim, this.pitch));
      this.moved = true;
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      inputAt = handAt = performance.now();
      const perNotch = e.deltaMode === 1 ? 3 : e.deltaMode === 2 ? 1 : 100;
      const parallel = this.projection === 'orthographic';
      // A sideways scroll (a trackpad's two fingers, a tilting wheel) pans a
      // parallel view, as it scrolls a map. Shift+wheel arrives as one too.
      if (parallel && !e.shiftKey && e.deltaX !== 0 && !this.followHeld) {
        const px = e.deltaMode === 0 ? e.deltaX : (e.deltaX / perNotch) * 100;
        this.panOrthoPixels(-px, 0, canvas.clientHeight);
      }
      // Shift turns a wheel into a horizontal scroll in Chromium on Windows:
      // the notch arrives as deltaX.
      const delta = e.deltaY !== 0 ? e.deltaY : e.shiftKey ? e.deltaX : 0;
      if (delta === 0) return;
      const notches = Math.max(-4, Math.min(4, delta / perNotch));
      // Ctrl held on the keyboard with the wheel cuts the front of a parallel
      // view away (`cut`). A trackpad's pinch also comes as a wheel with Ctrl,
      // but with no key pressed: that one zooms.
      if (parallel && e.ctrlKey && this.ctrlHeld) {
        this.cutBy(-notches);
        return;
      }
      if (parallel) {
        // Orthographic has no forward motion that changes apparent size, so the
        // wheel has to drive the frustum extent instead - by notches, as the fly
        // speed is, and about the pointer. The old 12% a notch centred on the
        // middle needed some forty notches from a whole map to a building, and
        // the building drifted out of the picture on the way.
        const r = canvas.getBoundingClientRect();
        const aspect = r.width > 0 && r.height > 0 ? r.width / r.height : 1;
        const nx = r.width > 0 ? ((e.clientX - r.left) / r.width) * 2 - 1 : 0;
        const ny = r.height > 0 ? 1 - ((e.clientY - r.top) / r.height) * 2 : 0;
        this.zoomOrthoAt(ORTHO_ZOOM_PER_NOTCH ** notches, nx, ny, aspect);
        return;
      }
      // In perspective the wheel zooms toward the pointer, Ctrl+wheel tunes
      // the fly speed (or the other way round, as `wheelAction` says). The
      // wheel was the speed alone once, as in the games' free cameras, and a
      // first look at a battle framed from kilometres became a flight past it.
      // Ctrl held on the keyboard only: a trackpad's pinch says Ctrl with no key
      // down, and zooms. Not Shift: Shift is held to fly fast, and a zoom while
      // flying fast set the speed instead (2026-12-20).
      const other = e.ctrlKey && this.ctrlHeld;
      if ((this.wheelAction === 'zoom') !== other) {
        const r = canvas.getBoundingClientRect();
        this.zoomAt(e.clientX - r.left, e.clientY - r.top, r.width, r.height, notches);
        return;
      }
      // The speed, counted in notches rather than scaled from `deltaY` directly. The old
      // form gave about 11% per notch, which sounds fine until you note where
      // the speed starts: framing an eight-kilometre map sets it to some
      // thousands of metres a second, and climbing down from there to walking
      // pace took upwards of sixty notches. The floor was never the problem —
      // reaching it was. Half again per notch crosses the whole usable range in
      // about twenty, so slowing down to inspect a building is a flick.
      //
      // `deltaY` per notch is not portable — a hundred or so in pixel mode, low
      // single digits in line mode — hence the normalisation, and the clamp so
      // one fast flick of an inertial trackpad cannot skip four decades.
      this.speed *= WHEEL_PER_NOTCH ** -notches;
      this.speed = Math.max(MIN_FLY_SPEED, Math.min(200_000, this.speed));
      this.speedSetAt = performance.now();
    };
    const onContextMenu = (e: Event) => e.preventDefault();
    // A double click brings what is under it to the middle of the view: a
    // parallel view slides there, a perspective one turns to it.
    const onDblClick = (e: MouseEvent) => {
      if (e.button !== 0 || this.dblFilter?.(e)) return;
      inputAt = handAt = performance.now();
      const r = canvas.getBoundingClientRect();
      if (!(r.width > 0 && r.height > 0)) return;
      if (this.centreOn(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2, r.width / r.height)) this.onCentred?.();
    };

    // Touch: one finger drags (pans a parallel view, looks in perspective),
    // two pinch to zoom about their middle, move together to pan a parallel
    // view and twist to turn it. Pointer events, so a pen or a touch screen
    // on any browser that has them. A pen is a finger here (no. 40): where a
    // tool takes the press (`inkFilter`, marks/ink.ts) one pointer draws and
    // the camera leaves it; two fingers always move the map.
    const touches = new Map<number, { x: number; y: number }>();
    let pinch: { d: number; a: number; x: number; y: number } | null = null;
    /** A pen down: fingers then are the hand resting beside it, and move nothing (marks/ink.ts keeps them from the tools too). */
    let pen: number | null = null;
    const twoFinger = () => {
      const [p, q] = [...touches.values()];
      return { d: Math.hypot(q.x - p.x, q.y - p.y), a: Math.atan2(q.y - p.y, q.x - p.x), x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
    };
    const onPointerDown = (e: PointerEvent) => {
      if (!inks(e.pointerType)) return;
      touchedAt = performance.now();
      e.preventDefault();
      if (e.pointerType === 'pen') {
        if (pen !== null) return;
        pen = e.pointerId;
        // A palm already down: it never was a gesture.
        touches.clear();
      } else if (pen !== null) return;
      canvas.setPointerCapture?.(e.pointerId);
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      this.glide = null;
      pinch = touches.size === 2 ? twoFinger() : null;
      flownAt = performance.now();
    };
    const onPointerMove = (e: PointerEvent) => {
      if (!inks(e.pointerType)) return;
      const was = touches.get(e.pointerId);
      if (!was) return;
      touchedAt = performance.now();
      const now = { x: e.clientX, y: e.clientY };
      touches.set(e.pointerId, now);
      flownAt = handAt = performance.now();
      const parallel = this.projection === 'orthographic';
      if (touches.size === 1) {
        if (this.inkFilter?.()) return;
        const dx = now.x - was.x;
        const dy = now.y - was.y;
        if (parallel && !this.followHeld) this.panOrthoPixels(dx, dy, canvas.clientHeight);
        else if (parallel) this.turnOrtho(-dx * 0.004);
        else this.look(dx * 0.004, dy * 0.004);
        return;
      }
      if (touches.size !== 2 || !pinch) return;
      const next = twoFinger();
      const r = canvas.getBoundingClientRect();
      const aspect = r.width > 0 && r.height > 0 ? r.width / r.height : 1;
      const nx = r.width > 0 ? ((next.x - r.left) / r.width) * 2 - 1 : 0;
      const ny = r.height > 0 ? 1 - ((next.y - r.top) / r.height) * 2 : 0;
      const ratio = next.d > 1 && pinch.d > 1 ? pinch.d / next.d : 1;
      if (parallel) {
        if (!this.followHeld) this.panOrthoPixels(next.x - pinch.x, next.y - pinch.y, canvas.clientHeight);
        if (ratio !== 1) this.zoomOrthoAt(ratio, nx, ny, aspect);
        let da = next.a - pinch.a;
        if (da > Math.PI) da -= 2 * Math.PI;
        if (da < -Math.PI) da += 2 * Math.PI;
        // The map turns with the fingers: a clockwise twist turns it clockwise.
        if (Math.abs(da) > 1e-4) this.turnOrtho(da);
      } else if (ratio !== 1) {
        this.zoomAt(next.x - r.left, next.y - r.top, r.width, r.height, Math.log(ratio) / Math.log(ZOOM_PER_NOTCH));
      }
      pinch = next;
    };
    const onPointerUp = (e: PointerEvent) => {
      if (!inks(e.pointerType)) return;
      touchedAt = performance.now();
      if (e.pointerId === pen) pen = null;
      touches.delete(e.pointerId);
      pinch = touches.size === 2 ? twoFinger() : null;
    };
    // The page must not scroll or zoom under a finger on the view.
    const style = (canvas as { style?: CSSStyleDeclaration }).style;
    const touchAction = style?.touchAction ?? '';
    if (style) style.touchAction = 'none';

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    canvas.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mouseup', onMouseUp);
    window.addEventListener('mousemove', onMouseMove);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('contextmenu', onContextMenu);
    canvas.addEventListener('dblclick', onDblClick);
    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointercancel', onPointerUp);
    document.addEventListener('pointerlockchange', onPointerLockChange);

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      canvas.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('mouseup', onMouseUp);
      window.removeEventListener('mousemove', onMouseMove);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('contextmenu', onContextMenu);
      canvas.removeEventListener('dblclick', onDblClick);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerUp);
      if (style) style.touchAction = touchAction;
      document.removeEventListener('pointerlockchange', onPointerLockChange);
    };
  }

  /** Ctrl is down on the keyboard (not merely said by a pinch's wheel events). */
  ctrlHeld = false;
  /** Called when a double click centred the view: its first click's pick card is not what it asked for. */
  onCentred: (() => void) | null = null;
  /** Double clicks another tool takes (the board's finish, a polygon's close); true leaves the camera still. */
  dblFilter: ((e: MouseEvent) => boolean) | null = null;
  /**
   * The view follows a unit (set by the engine each frame): the follow places
   * the camera, so a parallel view's drags turn about the unit rather than pan.
   */
  followHeld = false;
  /**
   * What lies under a canvas point (CSS pixels), in the camera's space, or
   * null: the middle a parallel view turns about. Set by the engine.
   */
  pivotAt: ((cssX: number, cssY: number) => Vector3 | null) | null = null;
  /** The canvas the input comes from, for the pivot under the middle of the picture. */
  private canvas: HTMLCanvasElement | null = null;

  /**
   * The parallel view's cut: a plane square to the view, fixed in the world
   * (`fwd . p = cutPlane`, in the camera's space), in front of which nothing
   * is drawn - so what walls, roofs and terrain hid is seen. Null is no cut.
   * With `slab` above 0 only that much behind the plane is drawn, a slice.
   * Fixed in the world, so panning and zooming leave it where it is; turning
   * turns it about the middle with the view. Its depth (`cut`) is counted
   * from the front of what is in view (`viewFront`), which is where it starts.
   */
  private cutPlane: number | null = null;
  slab = 0;
  /** The view direction the plane was last set square to. */
  private readonly cutFwd = new Vector3();
  /** The depth the cut had last update, kept when the view turns some other way (a preset). */
  private cutDepthWas = 0;
  /**
   * Where the plane is from the camera's position, along the view: what a
   * view following a unit keeps, so the cut goes along with the unit (the
   * follow moves the camera with it) instead of staying behind in the world.
   */
  private cutFromEye = 0;
  /** A depth asked for (the panel's slider), set once the view has been measured. */
  private cutAsked: number | null = null;
  /** Set when the camera itself moved or ended the cut (the wheel, leaving the view): the engine tells the store. */
  cutChanged = false;
  /** The scene's boxes in the camera's space (set by the engine each frame), null for none: what the cut is measured on. */
  sceneBoxes: Bounds[] | null = null;
  /** Boxes to measure on when none of `sceneBoxes` is in view (all of the data: a unit followed far out). */
  sceneFallback: Bounds[] | null = null;
  /**
   * Where what is in view starts and ends along the view, from the camera's
   * position (world units: the scene's boxes inside the picture's rectangle,
   * worked out each update). The cut is counted from the front, and goes no
   * further than the back.
   */
  viewFront = 0;
  viewBack = 0;

  /** How deep the cut is: world units past the front of what is in view, 0 with none. */
  get cut(): number {
    if (this.cutPlane === null) return 0;
    const f = this.forward(this.tmp);
    return Math.max(0, this.cutPlane - f.dot(this.position) - this.viewFront);
  }

  /** Whether a cut (or a slice) is on. */
  get cutOn(): boolean {
    return this.cutPlane !== null;
  }

  /** Ask for a cut this deep (world units past the front of what is in view) and a slice this thick; 0 and 0 end it. */
  setCut(depth: number, slab: number): void {
    const d = Number.isFinite(depth) ? Math.max(0, depth) : 0;
    this.slab = Number.isFinite(slab) ? Math.max(0, slab) : 0;
    if (d <= 0 && this.slab <= 0) {
      this.cutPlane = null;
      this.cutAsked = null;
    } else this.cutAsked = d;
    this.moved = true;
  }

  /** The cut a wheel notch at a time: a twenty-fifth of the picture's height, so it steps finer zoomed in. */
  cutBy(notches: number): void {
    if (!Number.isFinite(notches) || notches === 0 || this.projection !== 'orthographic') return;
    const f = this.forward(this.tmp);
    const at = f.dot(this.position);
    if (this.cutPlane === null) {
      if (notches < 0) return;
      this.cutPlane = at + this.viewFront;
      this.cutFwd.copy(f);
    }
    const step = Math.max(1e-3, this.orthoHeight / 25);
    const lo = at + this.viewFront;
    const hi = at + Math.max(this.viewFront, this.viewBack);
    this.cutPlane = Math.max(Math.min(this.cutPlane, lo), Math.min(hi, this.cutPlane + notches * step));
    // Backed out to the front of what is in view, the cut ends.
    if (notches < 0 && this.cutPlane <= lo + 1e-6 && this.slab <= 0) this.cutPlane = null;
    if (this.cutPlane !== null) this.cutFromEye = this.cutPlane - at;
    this.cutChanged = true;
    this.moved = true;
  }

  /**
   * `viewFront` and `viewBack` from the boxes, and the cut kept square to
   * the view: a view turned by other means than `turnOrtho` (a preset, a
   * typed angle) keeps the depth it had.
   */
  private measureView(aspect: number): void {
    const boxes = this.projection === 'orthographic' ? this.sceneBoxes : null;
    const f = this.forward(new Vector3());
    const measure = (b: Bounds[] | null) => (b ? viewDepthRange(b, this.position, this.yaw, this.pitch, this.orthoHeight * 0.5 * aspect, this.orthoHeight * 0.5) : null);
    const range = measure(boxes) ?? (boxes ? measure(this.sceneFallback) : null);
    if (!range) {
      this.viewFront = 0;
      this.viewBack = 0;
      // Nothing to cut into, or not a parallel view: no cut.
      if (this.cutPlane !== null || this.slab > 0) this.cutChanged = true;
      this.cutPlane = null;
      this.cutAsked = null;
      this.slab = 0;
      return;
    }
    this.viewFront = range.lo;
    this.viewBack = range.hi;
    const at = f.dot(this.position);
    if (this.cutAsked !== null) {
      this.cutPlane = at + range.lo + Math.min(this.cutAsked, range.hi - range.lo);
      this.cutFwd.copy(f);
      this.cutAsked = null;
    } else if (this.cutPlane !== null && this.followHeld) {
      // Following: as far from the camera, which the follow keeps at the unit.
      this.cutPlane = at + this.cutFromEye;
      this.cutFwd.copy(f);
    } else if (this.cutPlane !== null && f.distanceToSquared(this.cutFwd) > 1e-12) {
      this.cutPlane = at + range.lo + this.cutDepthWas;
      this.cutFwd.copy(f);
    }
    if (this.cutPlane !== null) {
      this.cutDepthWas = Math.max(0, this.cutPlane - at - range.lo);
      this.cutFromEye = this.cutPlane - at;
    }
  }

  /** Mouse or finger look in perspective: `dx`, `dy` radians, as a drag turns it. */
  private look(dx: number, dy: number): void {
    this.yaw -= dx;
    this.pitch -= dy * (this.invertY ? -1 : 1);
    const lim = Math.PI / 2 - 1e-3;
    this.pitch = Math.max(-lim, Math.min(lim, this.pitch));
    this.moved = true;
  }

  /**
   * Drag a parallel view by `dx`, `dy` CSS pixels of a canvas `heightPx`
   * tall: the ground under the pointer moves with it, as a map is dragged.
   */
  panOrthoPixels(dx: number, dy: number, heightPx: number): void {
    if (!(heightPx > 0) || !Number.isFinite(dx + dy) || (dx === 0 && dy === 0)) return;
    const perPx = this.orthoHeight / heightPx;
    this.moveOrtho(dy * perPx, -dx * perPx, 0, 1);
  }

  /**
   * Turn a parallel view by `dyaw` radians about the vertical through what
   * lies under the middle of the picture, keeping its tilt: the isometric
   * angle stays the isometric angle, a top view stays a top view.
   */
  turnOrtho(dyaw: number): void {
    if (!Number.isFinite(dyaw) || dyaw === 0) return;
    // Following, the follow places the camera about the unit from the yaw.
    const pivot = this.followHeld ? null : this.pivotUnderMiddle();
    // The cut turns with the view about the middle: as far in front of it as it was.
    const rel = this.cutPlane !== null ? this.cutPlane - this.forward(this.tmp).dot(pivot ?? this.position) : 0;
    if (pivot) {
      const c = Math.cos(dyaw);
      const s = Math.sin(dyaw);
      const x = this.position.x - pivot.x;
      const z = this.position.z - pivot.z;
      // Ry(dyaw), as yaw turns the view.
      this.position.x = pivot.x + x * c + z * s;
      this.position.z = pivot.z - x * s + z * c;
    }
    this.yaw += dyaw;
    if (this.cutPlane !== null) {
      const f = this.forward(this.tmp);
      this.cutPlane = f.dot(pivot ?? this.position) + rel;
      this.cutFromEye = this.cutPlane - f.dot(this.position);
      this.cutFwd.copy(f);
    }
    this.moved = true;
  }

  /** What lies under the middle of the picture, else the point the focus distance away. */
  private pivotUnderMiddle(): Vector3 {
    const w = this.canvas?.clientWidth ?? 0;
    const h = this.canvas?.clientHeight ?? 0;
    const hit = w > 0 && h > 0 ? this.pivotAt?.(w / 2, h / 2) : null;
    if (hit && Number.isFinite(hit.x + hit.y + hit.z)) return hit;
    return this.forward(new Vector3()).multiplyScalar(this.focusDistance).add(this.position);
  }

  /**
   * Bring a point of the picture (normalised device coordinates) to its
   * middle, gliding there: a parallel view slides over, a perspective one
   * turns to it.
   */
  centreOn(ndcX: number, ndcY: number, aspect: number): boolean {
    if (!Number.isFinite(ndcX + ndcY + aspect) || this.followHeld) return false;
    if (this.projection === 'orthographic') {
      const half = this.orthoHeight * 0.5;
      const before = this.position.clone();
      this.moveOrtho(ndcY * half, ndcX * half * aspect, 0, 1);
      const by = this.position.clone().sub(before);
      this.position.copy(before);
      this.glide = { kind: 'pan', by };
      return true;
    }
    const dir = new Vector3(ndcX, ndcY, 0.5).unproject(this.perspective).sub(this.perspective.position).normalize();
    if (!Number.isFinite(dir.x + dir.y + dir.z)) return false;
    const lim = Math.PI / 2 - 1e-3;
    const pitch = Math.max(-lim, Math.min(lim, Math.asin(Math.max(-1, Math.min(1, dir.y)))));
    let yaw = Math.atan2(-dir.x, -dir.z);
    while (yaw - this.yaw > Math.PI) yaw -= 2 * Math.PI;
    while (yaw - this.yaw < -Math.PI) yaw += 2 * Math.PI;
    this.glide = { kind: 'turn', yaw, pitch };
    return true;
  }

  /** A double click's glide under way: the rest of the slide, or the angles to turn to. */
  private glide: { kind: 'pan'; by: Vector3 } | { kind: 'turn'; yaw: number; pitch: number } | null = null;

  /** A step of the glide: most of the way in a fifth of a second, whatever the frame rate. */
  private stepGlide(dt: number): void {
    const g = this.glide;
    if (!g) return;
    const k = dt > 0 ? 1 - Math.exp(-dt / 0.06) : 0;
    if (g.kind === 'pan') {
      const step = g.by.clone().multiplyScalar(k);
      this.position.add(step);
      g.by.sub(step);
      if (g.by.length() < this.orthoHeight * 1e-4) {
        this.position.add(g.by);
        this.glide = null;
      }
    } else {
      this.yaw += (g.yaw - this.yaw) * k;
      this.pitch += (g.pitch - this.pitch) * k;
      if (Math.abs(g.yaw - this.yaw) + Math.abs(g.pitch - this.pitch) < 1e-4) {
        this.yaw = g.yaw;
        this.pitch = g.pitch;
        this.glide = null;
      }
    }
    this.moved = true;
  }

  invertY = false;
  /** The key that flies down besides Q (`DescendKey`). */
  descendKey: DescendKey = 'none';
  /**
   * How far behind its position the parallel view still draws, in world units:
   * set by the engine to the scene's reach, and put into the orthographic
   * near plane as a negative distance. A parallel projection has no
   * foreshortening, so what lies behind the camera's position can be drawn
   * like anything else - and must be: without it, flying down or zooming in an
   * isometric view sliced the ground off at the camera.
   */
  orthoBack = 0;

  /** Whether a movement key is held: the page guards against closing then (browserKeys.ts). */
  get flying(): boolean {
    for (const code of this.keys) if (FLY_KEYS.has(code)) return true;
    return this.dragging;
  }

  /** Advance by `dt` seconds of wall clock. */
  update(dt: number, aspect: number, fov: number, near: number, far: number): void {
    const k = this.keys;
    if (k.size && this.flying) flownAt = performance.now();
    else if (this.dragging) flownAt = performance.now();
    let fwd = 0;
    let strafe = 0;
    let rise = 0;
    const held = (codes: string[]) => codes.some((c) => k.has(c));
    if (held(KEYS.forward)) fwd += 1;
    if (held(KEYS.back)) fwd -= 1;
    if (held(KEYS.right)) strafe += 1;
    if (held(KEYS.left)) strafe -= 1;
    if (held(KEYS.up)) rise += 1;
    // Down: Q always, and left Ctrl or Z as the View panel's choice says. Ctrl
    // is the default from the games, but Ctrl+W is the browser's "close tab"
    // and a page cannot always stop it (browserKeys.ts), so it can be moved.
    // In a parallel view Ctrl is the wheel's cut (`cutBy`), not a flight key.
    if (
      held(KEYS.down) ||
      (this.descendKey === 'ctrl' && held(KEYS.downCtrl) && this.projection !== 'orthographic') ||
      (this.descendKey === 'z' && held(KEYS.downZ))
    )
      rise -= 1;
    // Held movement keys move the camera every frame (Shift and Alt alone do not; a drag counts once it moves).
    if (fwd || strafe || rise) handAt = performance.now();

    // The pad adds to the keyboard rather than replacing it, so both can be used
    // at once and neither has to be "the" input device.
    const pad = this.pad.read(dt, this.gamepad);
    this.padState = pad;
    if (pad.connected && !this.padPaused) {
      if (pad.forward || pad.strafe || pad.rise || pad.yawDelta || pad.pitchDelta || pad.zoom) inputAt = handAt = performance.now();
      fwd += pad.forward;
      strafe += pad.strafe;
      rise += pad.rise;
      if (this.projection === 'orthographic') {
        // A parallel view keeps its tilt (an isometric view stays isometric):
        // the stick turns it about the middle of the picture.
        if (pad.yawDelta !== 0) this.turnOrtho(pad.yawDelta);
      } else if (pad.yawDelta !== 0 || pad.pitchDelta !== 0) {
        this.yaw += pad.yawDelta;
        this.pitch += pad.pitchDelta;
        const lim = Math.PI / 2 - 1e-3;
        this.pitch = Math.max(-lim, Math.min(lim, this.pitch));
        this.moved = true;
      }
      if (pad.framePressed) this.frameRequested = true;
      if (this.projection === 'orthographic' && pad.zoom !== 0) {
        this.zoomOrtho(Math.exp(-pad.zoom * dt * 1.5));
      }
    }

    const boost = held(KEYS.boost) ? 6 : 1;
    const slow = held(KEYS.slow) ? 0.15 : 1;
    const scale = boost * slow * (pad.connected ? pad.speedScale : 1) * dt;

    // Clamp so keyboard and pad together cannot exceed full speed on an axis.
    const f1 = Math.max(-1, Math.min(1, fwd));
    const s1 = Math.max(-1, Math.min(1, strafe));
    const r1 = Math.max(-1, Math.min(1, rise));
    // Flying takes over from a double click's glide.
    if (f1 || s1 || r1) this.glide = null;
    if (this.projection === 'orthographic') this.moveOrtho(f1, s1, r1, this.orthoHeight * ORTHO_PAN_PER_SECOND * scale);
    else this.move(f1, s1, r1, this.speed * scale);

    const persp = this.perspective;
    if (
      persp.fov !== fov ||
      persp.aspect !== aspect ||
      persp.near !== near ||
      persp.far !== far
    ) {
      persp.fov = fov;
      persp.aspect = aspect;
      persp.near = near;
      persp.far = far;
      persp.updateProjectionMatrix();
      this.moved = true;
    }

    this.stepGlide(dt);

    const ortho = this.orthographic;
    const halfH = Math.max(1e-3, this.orthoHeight * 0.5);
    const halfW = halfH * aspect;
    const back = Number.isFinite(this.orthoBack) ? Math.max(0, this.orthoBack) : 0;
    // The cut (`orthoCut`): the near plane pushed past the scene's front, and
    // with a slab the far plane that far behind it. Off, the parallel view
    // draws everything, behind its position too.
    this.measureView(aspect);
    const at = this.cutPlane !== null ? this.cutPlane - this.forward(this.tmp).dot(this.position) : null;
    const planes = orthoCutPlanes(at, this.slab, near - back, far);
    const oNear = planes.near;
    far = planes.far;
    if (
      ortho.left !== -halfW ||
      ortho.top !== halfH ||
      ortho.near !== oNear ||
      ortho.far !== far
    ) {
      ortho.left = -halfW;
      ortho.right = halfW;
      ortho.top = halfH;
      ortho.bottom = -halfH;
      ortho.near = oNear;
      ortho.far = far;
      ortho.updateProjectionMatrix();
      this.moved = true;
    }

    // A pose that went non-finite - a jump to a point with no height, a
    // division by a zero length somewhere upstream - would leave the view
    // empty or, as NaN compares false against every clamp, wherever the
    // matrices happen to put it. The last good pose stands instead.
    const p = this.position;
    if (Number.isFinite(p.x + p.y + p.z + this.yaw + this.pitch + this.roll + this.orthoHeight)) {
      this.good.position.copy(p);
      this.good.yaw = this.yaw;
      this.good.pitch = this.pitch;
      this.good.roll = this.roll;
      this.good.orthoHeight = this.orthoHeight;
    } else {
      p.copy(this.good.position);
      this.yaw = this.good.yaw;
      this.pitch = this.good.pitch;
      this.roll = this.good.roll;
      this.orthoHeight = this.good.orthoHeight;
      this.moved = true;
    }

    this.euler.set(this.pitch, this.yaw, this.roll);
    for (const cam of [persp, ortho]) {
      cam.position.copy(this.position);
      cam.quaternion.setFromEuler(this.euler);
      cam.updateMatrixWorld(true);
    }
    const cam = this.camera;

    // Detect view change independently of the input flags, so programmatic
    // moves (UI edits, framing) also invalidate accumulation.
    const vp = this.viewProjScratch.multiplyMatrices(
      cam.projectionMatrix,
      cam.matrixWorldInverse,
    );
    if (!matrixNearlyEqual(vp, this.lastViewProj)) {
      this.moved = true;
      this.lastViewProj.copy(vp);
    }
  }

  /**
   * Unit view direction.
   *
   * Must agree with the orientation actually rendered, which comes from the YXZ
   * Euler below: `Ry(yaw) · Rx(pitch)` applied to the camera's local -Z gives
   * `(-sin(yaw)·cos(pitch), sin(pitch), -cos(yaw)·cos(pitch))`. Getting the X sign
   * wrong here is invisible at yaw 0 and exactly backwards at yaw ±90°, so it
   * shows up as WASD flying the wrong way only after you turn — and as `frame()`
   * placing the camera on the far side of the data for any preset that is not
   * front-on.
   */
  forward(out: Vector3): Vector3 {
    const cp = Math.cos(this.pitch);
    return out.set(-Math.sin(this.yaw) * cp, Math.sin(this.pitch), -Math.cos(this.yaw) * cp);
  }

  /** Unit right vector: `cross(forward, worldUp)`, normalised and level. */
  right(out: Vector3): Vector3 {
    return out.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
  }

  /**
   * Translate by view-relative amounts, each -1..1, scaled by `distance`.
   *
   * Both the keyboard and the pad funnel through here, which is the point: the
   * mapping from "forward" to a world-space offset exists once, so the two input
   * paths cannot disagree about which way forward is.
   *
   * Rise is along *world* up rather than the camera's own up, because a fly camera
   * that drifts sideways when you press up while pitched is unusable for framing.
   */
  move(forward: number, strafe: number, rise: number, distance: number): void {
    if (!forward && !strafe && !rise) return;
    const dir = this.forward(this.tmp);
    const side = this.right(this.tmp2);
    this.position.x += (dir.x * forward + side.x * strafe) * distance;
    this.position.y += (dir.y * forward + rise) * distance;
    this.position.z += (dir.z * forward + side.z * strafe) * distance;
    this.moved = true;
  }

  /**
   * Translate in a parallel view: forward and back move along the screen's up,
   * sideways along its right, rise along world up - each -1..1, scaled by
   * `distance`.
   *
   * Flying along the view axis, which is what forward means in perspective,
   * changes nothing on screen in a parallel projection: W and S did nothing in
   * an isometric view but walk the near plane through the ground. Screen-up
   * pans the picture the way every map and isometric game pans it.
   */
  moveOrtho(forward: number, strafe: number, rise: number, distance: number): void {
    if (!forward && !strafe && !rise) return;
    const side = this.right(this.tmp2);
    // Screen up: cross(right, forward), for the YXZ orientation the view has.
    const sp = Math.sin(this.pitch);
    const cp = Math.cos(this.pitch);
    const ux = -Math.sin(this.yaw) * -sp;
    const uz = -Math.cos(this.yaw) * -sp;
    this.position.x += (ux * forward + side.x * strafe) * distance;
    this.position.y += (cp * forward + rise) * distance;
    this.position.z += (uz * forward + side.z * strafe) * distance;
    this.moved = true;
  }

  /**
   * Zoom the parallel view by `factor` about a point of the picture, in
   * normalised device coordinates (0, 0 the middle): the world under that point
   * stays under it, as maps zoom to the pointer.
   */
  zoomOrthoAt(factor: number, ndcX: number, ndcY: number, aspect: number): void {
    const before = this.orthoHeight;
    this.zoomOrtho(factor);
    const k = 1 - this.orthoHeight / before;
    if (!k || !Number.isFinite(ndcX + ndcY)) return;
    const half = before * 0.5;
    this.moveOrtho(ndcY * half * k, ndcX * half * aspect * k, 0, 1);
  }

  /**
   * Zoom the perspective view toward what is under a canvas point (CSS
   * pixels of a `width` x `height` canvas) by `notches` of the wheel, negative
   * in: the camera moves along the ray through the point, so what is under the
   * pointer stays under it, and comes `ZOOM_PER_NOTCH` closer a notch. The fly
   * speed stays as it is: the wheel zooms, Ctrl+wheel sets the speed, and one
   * never does the other's job (it once scaled the speed with the distance, so
   * every zoom moved the speed slider too: two actions on one wheel).
   */
  zoomAt(x: number, y: number, width: number, height: number, notches: number): void {
    if (!(width > 0 && height > 0) || !Number.isFinite(notches) || notches === 0) return;
    const cam = this.perspective;
    const dir = this.tmp.set((x / width) * 2 - 1, 1 - (y / height) * 2, 0.5).unproject(cam).sub(cam.position);
    const len = dir.length();
    if (!(len > 0) || !Number.isFinite(len)) return;
    dir.divideScalar(len);
    const asked = this.depthAt?.(x, y);
    const d = Math.max(MIN_ZOOM_DISTANCE, asked != null && Number.isFinite(asked) && asked > 0 ? asked : this.focusDistance);
    const next = Math.max(MIN_ZOOM_DISTANCE, Math.min(5_000_000, d * ZOOM_PER_NOTCH ** notches));
    this.position.addScaledVector(dir, d - next);
    this.focusDistance = next;
    this.moved = true;
  }

  /**
   * Place the camera so `bounds` fills the view, along the current view
   * direction.
   *
   * Framing along the *current* direction rather than resetting to a default is
   * what makes "pick a preset, then frame" work: choosing Top and framing puts
   * the camera directly overhead rather than back at a three-quarter view.
   */
  frame(bounds: Bounds, fovDeg: number, keepOrientation = false, inset?: FrameInset): void {
    const [cx, cy, cz] = boundsCenter(bounds);
    const r = boundsRadius(bounds);
    if (!keepOrientation) {
      this.pitch = -0.62;
      this.yaw = 0;
    }
    const tan = Math.tan((fovDeg * Math.PI) / 360);
    // A bar over the view's left edge (the open Cut bar and its tag, DESIGN.md R3-10): the bounds fit the part right of
    // it, their middle in the middle of that part.
    const left = inset ? Math.max(0, Math.min(0.5, inset.left)) : 0;
    const aspect = inset ? Math.max(0.1, inset.aspect) : 1;
    const free = 1 - left;
    const dist = Math.max(r / tan, left > 0 ? r / (tan * aspect * free) : 0);
    const dir = this.forward(this.tmp);
    this.position.set(cx - dir.x * dist, cy - dir.y * dist, cz - dir.z * dist);
    this.speed = Math.max(1, r * 0.5);
    // Orthographic has no field of view, so its extent is set from the data.
    this.orthoHeight = r * 2.1 * (left > 0 ? Math.max(1, 1 / (aspect * free)) : 1);
    if (left > 0) {
      // The middle of the part right of the bar lies `left` of the half width off the view's middle: the camera steps
      // that far to the left (the half width at that distance, or the orthographic one).
      const half = this.projection === 'orthographic' ? (this.orthoHeight / 2) * aspect : dist * tan * aspect;
      this.position.addScaledVector(this.right(this.tmp2), -left * half);
    }
    // Framing is the one moment the camera genuinely knows what it is looking at,
    // so it is where the focus distance comes from.
    this.focusDistance = Math.max(1e-3, dist);
    this.moved = true;
  }

  /**
   * Point the camera without moving it, and adopt the preset's projection.
   *
   * Returns the projection it wants so the caller can push it into the store —
   * the camera does not own that setting, the UI does.
   */
  setPreset(name: string): Projection | null {
    const p = VIEW_PRESETS[name];
    if (!p) return null;
    // Projection first, orientation second. `setProjection` may restore a
    // remembered pose, which includes an orientation — so doing it the other way
    // round silently discards the angle the preset exists to set.
    if (p.projection && p.projection !== this.projection) this.setProjection(p.projection);
    this.setOrientationDegrees(p.yaw, p.pitch);
    return p.projection;
  }

  /**
   * Switch projection while keeping the subject the same size on screen.
   *
   * Without this the switch is a jump-cut: orthographic has no field of view, so
   * its frustum height is unrelated to how far away the camera is, and flipping
   * between them either zooms wildly or shows nothing at all. Matching them means
   * solving for the other parameter — the ortho height that a perspective camera
   * covers at the focus distance, and back again.
   *
   * Also remembers the perspective pose, so returning to it lands where you left
   * rather than at whatever the orthographic view had wandered to.
   */
  setProjection(next: Projection, focusDistance?: number): void {
    if (next === this.projection) return;
    const fovRad = (this.perspective.fov * Math.PI) / 180;

    if (next === 'orthographic') {
      // Remember where perspective was, so the trip back is free.
      this.savedPerspective = {
        position: this.position.clone(),
        yaw: this.yaw,
        pitch: this.pitch,
        speed: this.speed,
      };
      // A perspective camera covers `2 * d * tan(fov/2)` of world height at
      // distance d. Use that as the parallel view's height and the subject keeps
      // its size.
      const d = focusDistance ?? this.focusDistance;
      this.orthoHeight = Math.max(0.01, 2 * d * Math.tan(fovRad / 2));
    } else {
      // Back to perspective: place the camera at the distance whose field of view
      // covers the parallel view's height, looking the same way.
      const d = this.orthoHeight / (2 * Math.tan(fovRad / 2));
      const saved = this.savedPerspective;
      if (saved) {
        this.position.copy(saved.position);
        this.yaw = saved.yaw;
        this.pitch = saved.pitch;
        this.speed = saved.speed;
      } else {
        // Nothing remembered: step back along the current view axis so the same
        // point stays centred at the same apparent scale.
        const dir = this.forward(this.tmp);
        const target = this.tmp2
          .copy(this.position)
          .addScaledVector(dir, this.focusDistance);
        this.position.copy(target).addScaledVector(dir, -d);
      }
    }
    this.projection = next;
    this.moved = true;
  }

  /**
   * Distance to whatever the view is currently framing.
   *
   * Kept as state rather than raytraced against the data: it is what the last
   * `frame()` used, which is the only distance the camera can honestly claim to
   * be looking *at*. Feeds both the projection switch and depth of field.
   */
  focusDistance = 1000;

  /** Zoom in orthographic mode, where there is no fly-forward equivalent. */
  zoomOrtho(factor: number): void {
    this.orthoHeight = Math.max(0.01, Math.min(5_000_000, this.orthoHeight * factor));
    this.moved = true;
  }

  setOrientationDegrees(yawDeg: number, pitchDeg: number): void {
    this.yaw = (yawDeg * Math.PI) / 180;
    const lim = Math.PI / 2 - 1e-3;
    this.pitch = Math.max(-lim, Math.min(lim, (pitchDeg * Math.PI) / 180));
    this.moved = true;
  }

  get yawDegrees(): number {
    return (this.yaw * 180) / Math.PI;
  }
  get pitchDegrees(): number {
    return (this.pitch * 180) / Math.PI;
  }
}

/**
 * A parallel view's near and far planes with the cut applied, as distances
 * from the camera's position along the view. `at` is where the cut plane is
 * (null: no cut), `slab` how much behind it is still drawn (0: everything).
 * Clipping at the projection's own planes is what makes the cut the same for
 * everything drawn - the level, heat, figures, tracks, the native viewport -
 * and for every click and label, which already leave out what lies outside
 * them.
 */
export function orthoCutPlanes(at: number | null, slab: number, near: number, far: number): { near: number; far: number } {
  if (at === null || !Number.isFinite(at)) return { near, far };
  const s = Number.isFinite(slab) ? Math.max(0, slab) : 0;
  const n = Math.max(near, at);
  const f = s > 0 ? Math.min(far, n + s) : far;
  return { near: n, far: Math.max(f, n + 1e-3) };
}

/**
 * Where boxes start and end along a parallel view, inside its picture: the
 * nearest and furthest depth (from `pos`, along the view of `yaw`, `pitch`)
 * of the boxes cut down to the view's rectangle of half sizes `halfW` by
 * `halfH` - so zoomed in on a building, its roof is the front, not the
 * corner of the map out of sight. Null when no box is in view.
 *
 * Exact: a linear function's extremes over the convex box-and-prism lie at
 * its corners, which are box corners inside the prism, the prism's four
 * edges where they enter and leave the box, and the box's edges where they
 * cross the prism's sides.
 */
export function viewDepthRange(
  boxes: readonly Bounds[],
  pos: { x: number; y: number; z: number },
  yaw: number,
  pitch: number,
  halfW: number,
  halfH: number,
): { lo: number; hi: number } | null {
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const f = [-Math.sin(yaw) * cp, sp, -Math.cos(yaw) * cp];
  const r = [Math.cos(yaw), 0, -Math.sin(yaw)];
  // Screen up: cross(right, forward).
  const u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
  const p = [pos.x, pos.y, pos.z];
  const dot = (a: number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const rel = (q: number[]) => [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
  const slack = 1e-6 * Math.max(1, halfW, halfH);
  let lo = Infinity;
  let hi = -Infinity;
  const take = (d: number) => {
    if (d < lo) lo = d;
    if (d > hi) hi = d;
  };
  const sides: [number[], number[], number, number][] = [
    [r, u, halfW, halfH],
    [u, r, halfH, halfW],
  ];
  for (const b of boxes) {
    const mn = [b.minX, b.minY, b.minZ];
    const mx = [b.maxX, b.maxY, b.maxZ];
    const corner = (i: number) => [i & 1 ? mx[0] : mn[0], i & 2 ? mx[1] : mn[1], i & 4 ? mx[2] : mn[2]];
    // Box corners inside the prism.
    for (let i = 0; i < 8; i++) {
      const q = rel(corner(i));
      if (Math.abs(dot(q, r)) <= halfW + slack && Math.abs(dot(q, u)) <= halfH + slack) take(dot(q, f));
    }
    // The prism's edges through the box (a slab test along f).
    for (const sx of [-1, 1])
      for (const sy of [-1, 1]) {
        let t0 = -Infinity;
        let t1 = Infinity;
        for (let k = 0; k < 3; k++) {
          const ok = p[k] + r[k] * sx * halfW + u[k] * sy * halfH;
          if (Math.abs(f[k]) < 1e-12) {
            if (ok < mn[k] || ok > mx[k]) t0 = Infinity;
            continue;
          }
          const a = (mn[k] - ok) / f[k];
          const c = (mx[k] - ok) / f[k];
          t0 = Math.max(t0, Math.min(a, c));
          t1 = Math.min(t1, Math.max(a, c));
        }
        if (t0 <= t1) {
          take(t0);
          take(t1);
        }
      }
    // The box's edges across the prism's sides.
    for (let i = 0; i < 8; i++)
      for (const bit of [1, 2, 4]) {
        if (i & bit) continue;
        const a = rel(corner(i));
        const c = rel(corner(i | bit));
        for (const [axis, other, half, halfO] of sides)
          for (const side of [-half, half]) {
            const sa = dot(a, axis) - side;
            const sc = dot(c, axis) - side;
            if ((sa < 0 && sc < 0) || (sa > 0 && sc > 0) || sa === sc) continue;
            const k = sa / (sa - sc);
            const q = [a[0] + (c[0] - a[0]) * k, a[1] + (c[1] - a[1]) * k, a[2] + (c[2] - a[2]) * k];
            if (Math.abs(dot(q, other)) <= halfO + slack) take(dot(q, f));
          }
      }
  }
  return Number.isFinite(lo) && Number.isFinite(hi) && hi >= lo ? { lo, hi } : null;
}

/**
 * Mouse-look deltas with the browser's spikes taken out.
 *
 * Under pointer lock Chromium on Windows now and then reports one movement
 * event of hundreds or thousands of pixels that no hand made: on the first
 * event after the lock is granted (the pointer's jump to where the lock parks
 * it), and at random with accelerated, high-polling mice. At the camera's
 * 0.0022 rad a pixel, a single upward spike of 700 px is ninety degrees - the
 * view snapped straight up into the sky and stayed there against the pitch
 * clamp. A real flick does not arrive as one event out of nowhere: it builds
 * over the events before it. So an event is dropped when it is large in
 * absolute terms *and* many times what the recent events were, and the first
 * locked event is dropped outright. Non-finite deltas are dropped too.
 */
export class MouseDeltaFilter {
  /** Below this many pixels an event is always believed. */
  static readonly FLOOR = 200;
  /** How many times the recent movement an event may be before it is a spike. */
  static readonly RATIO = 8;
  /** Recent movement per event, decaying. */
  private recent = 0;
  private lastAt = -Infinity;
  private skipNext = false;
  /** Rejected events in a row: a run of them is the hand after all. */
  private rejected = 0;

  /** Start afresh: a new drag, or the lock just came (`skipFirst`). */
  reset(skipFirst = false): void {
    this.recent = 0;
    this.lastAt = -Infinity;
    this.skipNext = skipFirst;
    this.rejected = 0;
  }

  /** Whether to turn the camera by this movement. `at` is the event's time in ms. */
  accept(dx: number, dy: number, at: number): boolean {
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return false;
    const mag = Math.hypot(dx, dy);
    if (this.skipNext) {
      this.skipNext = false;
      if (mag > MouseDeltaFilter.FLOOR / 4) return false;
    }
    // A pause forgets the pace of the movement before it.
    if (at - this.lastAt > 250) this.recent = 0;
    this.lastAt = at;
    const spike = mag > MouseDeltaFilter.FLOOR && mag > MouseDeltaFilter.RATIO * Math.max(this.recent, 4);
    if (spike && this.rejected < 2) {
      this.rejected++;
      return false;
    }
    this.rejected = 0;
    this.recent = this.recent === 0 ? mag : this.recent * 0.6 + mag * 0.4;
    return true;
  }
}

function matrixNearlyEqual(a: Matrix4, b: Matrix4): boolean {
  const ae = a.elements;
  const be = b.elements;
  for (let i = 0; i < 16; i++) {
    if (Math.abs(ae[i] - be[i]) > 1e-7) return false;
  }
  return true;
}
