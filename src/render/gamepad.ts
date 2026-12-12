/**
 * Gamepad flight control.
 *
 * XInput pads (and anything else the browser maps to the "standard" layout)
 * arrive through the Gamepad API: their state is polled (read in the render
 * loop, `readPads`), only their plugging in and out comes as events, and those
 * decide whether polling happens at all (`usablePadKnown`, see below).
 *
 * Sticks are treated as an analogue throttle, not a direction: a radial deadzone
 * plus a response curve, because a raw axis makes slow, precise framing
 * impossible and that is most of what a camera in a telemetry viewer is for.
 */

export interface GamepadSettings {
  enabled: boolean;
  /** Radial deadzone, 0..1. Below this the stick reads as centred. */
  deadzone: number;
  /**
   * Response exponent. 1 is linear; higher gives finer control near centre and
   * still reaches full speed at the rim.
   */
  curve: number;
  /** Degrees per second at full right-stick deflection. */
  lookSpeed: number;
  /** Multiplier on the camera's fly speed at full left-stick deflection. */
  moveScale: number;
  invertY: boolean;
  /** Swap which stick moves and which looks. */
  swapSticks: boolean;
  /**
   * Follow this exact device (`Gamepad.id`) whatever its layout, or `null` to
   * follow whichever standard-layout pad is in use.
   *
   * The escape hatch for the rule below. Someone who genuinely wants to fly the
   * camera with a HOTAS can name it here and get the axes mapped as if it were a
   * pad; nothing else will opt them in by accident.
   */
  deviceId: string | null;
}

export const DEFAULT_GAMEPAD: GamepadSettings = {
  enabled: true,
  deadzone: 0.12,
  curve: 2,
  lookSpeed: 150,
  moveScale: 1,
  invertY: false,
  swapSticks: false,
  deviceId: null,
};

/**
 * Is this a pad we are willing to drive the camera from?
 *
 * The Gamepad API reports *every* HID device with axes and buttons — flight
 * sticks, throttles, pedals, wheels — and `mapping: "standard"` is the browser
 * saying "I recognised this as an XInput-style pad and put the axes where you
 * expect them". Anything else is a device whose axis order this code has no way
 * to know.
 *
 * Guessing is not harmlessly wrong, it is actively broken, because a HOTAS does
 * not rest at zero. On the machine this was found on, a VKB Gunfighter reported
 * axes 0 and 1 sitting at -1.0 and +1.0 and a VPC throttle sat at -0.95: resting
 * positions for a twist axis and a throttle lever, full deflection to anything
 * reading them as a stick. The camera yawed continuously and pitched to its
 * +90 degree clamp within a second and a half of load, with nothing touched. A
 * radial deadzone cannot help — the input is not near centre, it is pinned at the
 * rim — and the viewer looked broken rather than mis-configured.
 *
 * So: standard layout only, unless the device was named deliberately.
 */
export function isUsablePad(pad: { id: string; mapping: string }, deviceId: string | null): boolean {
  if (deviceId !== null) return pad.id === deviceId;
  return pad.mapping === 'standard';
}

/** What the pad is asking for this frame, in the same terms as the keyboard. */
export interface GamepadInput {
  connected: boolean;
  id: string | null;
  /** -1..1, positive is right. */
  strafe: number;
  /** -1..1, positive is forward. */
  forward: number;
  /** -1..1, positive is up. */
  rise: number;
  /** Radians to add to yaw this frame. */
  yawDelta: number;
  /** Radians to add to pitch this frame. */
  pitchDelta: number;
  /** Multiplier on move speed from the shoulder buttons. */
  speedScale: number;
  /** True on the frame a "frame the data" button was pressed. */
  framePressed: boolean;
  /** Signed zoom request for orthographic mode. */
  zoom: number;
}

const IDLE: GamepadInput = {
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

/**
 * Standard-layout button indices.
 *
 * Named because the numbers are meaningless on sight and because a pad that does
 * not report `mapping: "standard"` may order them differently — in which case the
 * axes still work and these degrade to doing nothing useful rather than something
 * surprising.
 */
const BTN_A = 0;
const BTN_Y = 3;
const BTN_LB = 4;
const BTN_RB = 5;
const BTN_LT = 6;
const BTN_RT = 7;

/**
 * The devices plugged in, by index, as the page's `gamepadconnected` /
 * `gamepaddisconnected` events name them (each carries the device's id and
 * layout): known without asking `navigator.getGamepads`.
 *
 * Why: in the desktop app `getGamepads` sometimes waits on the browser for
 * 70-110 ms (seen while a big level loads), and asked every frame that is a
 * dropped frame each time. Flight gear (a HOTAS, pedals, a wheel) counts as a
 * gamepad too, so on a simulator PC something is nearly always plugged in. Now
 * it is asked only while a device that can drive the camera (a standard pad,
 * or the one named in the settings) is plugged in; a HOTAS alone never makes
 * the frame ask. While that pad is idle (nothing touched for 3 s) it is asked
 * at most every 150 ms, every frame again from the first touch; the camera,
 * the quick wheel and the settings share one answer a frame (`readPads`).
 */
export interface PadDevice {
  index: number;
  id: string;
  mapping: string;
}

const known = new Map<number, PadDevice>();
const listeners = new Set<() => void>();
let watching = false;
/** No window (tests, workers): nothing to listen to; `getGamepads` is asked as before. */
let noEvents = false;

/** Learns the devices from the API itself: only on an event that names none (a page's own stand-in). */
function lookOnce(): void {
  known.clear();
  try {
    for (const p of navigator.getGamepads?.() ?? []) if (p?.connected) known.set(p.index, { index: p.index, id: p.id, mapping: p.mapping });
  } catch {
    // No pads to look at.
  }
}

let unwatch: (() => void) | null = null;

function watchPads(): void {
  if (watching) return;
  watching = true;
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
    noEvents = true;
    return;
  }
  const changed = () => {
    for (const f of listeners) f();
  };
  const on = (e: Event) => {
    const g = (e as GamepadEvent).gamepad;
    if (g) known.set(g.index, { index: g.index, id: g.id, mapping: g.mapping });
    else lookOnce();
    // Just plugged in or first pressed: read it every frame from now.
    lastTouched = nowMs();
    changed();
  };
  const off = (e: Event) => {
    const g = (e as GamepadEvent).gamepad;
    if (g) known.delete(g.index);
    else lookOnce();
    changed();
  };
  const w = window;
  w.addEventListener('gamepadconnected', on);
  w.addEventListener('gamepaddisconnected', off);
  unwatch = () => {
    w.removeEventListener('gamepadconnected', on);
    w.removeEventListener('gamepaddisconnected', off);
  };
}

// Listening from the start: a device announced before the first frame is not missed.
watchPads();

/** The devices plugged in, as the events said (every device: pads, sticks, throttles). */
export function knownPads(): PadDevice[] {
  watchPads();
  return [...known.values()].sort((a, b) => a.index - b.index);
}

/** Called when a device is plugged in or out; returns the unsubscribe. */
export function onPadsChange(f: () => void): () => void {
  watchPads();
  listeners.add(f);
  return () => listeners.delete(f);
}

/** Whether a device that may drive the camera is plugged in (by the events; true without them, as before). */
export function usablePadKnown(deviceId: string | null): boolean {
  watchPads();
  if (noEvents) return true;
  for (const d of known.values()) if (isUsablePad(d, deviceId)) return true;
  return false;
}

/** Idle: no pad touched for this long, the pads are asked less often. */
export const PAD_IDLE_AFTER_MS = 3000;
/** How often an idle pad is asked (a press waits at most this long before it is seen). */
export const PAD_IDLE_EVERY_MS = 150;
/** One answer a frame for every reader (camera, quick wheel): asked again only after this long. */
const PAD_SAME_FRAME_MS = 4;

const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
let lastTouched = -Infinity;
let cached: ReadonlyArray<Gamepad | null> = [];
let cachedAt = -Infinity;

/**
 * The pads as `navigator.getGamepads` says, asked at most once a frame and,
 * while no pad has been touched for `PAD_IDLE_AFTER_MS`, at most every
 * `PAD_IDLE_EVERY_MS`. Only call it while `usablePadKnown` (see the top).
 */
export function readPads(t = nowMs()): ReadonlyArray<Gamepad | null> {
  if (typeof navigator === 'undefined' || !navigator.getGamepads) return [];
  const every = t - lastTouched > PAD_IDLE_AFTER_MS ? PAD_IDLE_EVERY_MS : PAD_SAME_FRAME_MS;
  if (t - cachedAt >= every || t < cachedAt) {
    cached = [...navigator.getGamepads()];
    cachedAt = t;
    // A standard pad's resting sticks are near 0; a named stick's rest anywhere (it marks itself, `padInUse`).
    if (cached.some((p) => !!p?.connected && p.mapping === 'standard' && isTouched(p))) lastTouched = t;
  }
  return cached;
}

/** A pad being read on purpose (a named, non-standard device): asked every frame while it is. */
export function padInUse(t = nowMs()): void {
  lastTouched = t;
}

/** Anything off rest, however slightly: a gentle push must not be read only every 150 ms. */
function isTouched(pad: Gamepad): boolean {
  for (const a of pad.axes) if (Math.abs(a) > 0.08) return true;
  for (const b of pad.buttons) if (b.pressed || b.value > 0.05) return true;
  return false;
}

/** Tests: forget what the events said and what was read. */
export function resetPadWatch(): void {
  unwatch?.();
  unwatch = null;
  known.clear();
  listeners.clear();
  watching = false;
  noEvents = false;
  lastTouched = -Infinity;
  cached = [];
  cachedAt = -Infinity;
  watchPads();
}

export class GamepadReader {
  private lastFrameButton = false;
  /** Index of the pad we are following, so two pads don't fight. */
  private activeIndex: number | null = null;

  /**
   * Read the pad. `dt` is wall-clock seconds, so look speed is frame-rate
   * independent.
   */
  read(dt: number, settings: GamepadSettings): GamepadInput {
    if (!settings.enabled || typeof navigator === 'undefined' || !navigator.getGamepads || !usablePadKnown(settings.deviceId)) {
      this.lastFrameButton = false;
      this.activeIndex = null;
      return IDLE;
    }

    const pad = this.pick(settings.deviceId);
    if (!pad) {
      this.lastFrameButton = false;
      this.activeIndex = null;
      return IDLE;
    }
    if (pad.mapping !== 'standard') padInUse();

    const axis = (i: number) => pad.axes[i] ?? 0;
    const move = settings.swapSticks ? [axis(2), axis(3)] : [axis(0), axis(1)];
    const look = settings.swapSticks ? [axis(0), axis(1)] : [axis(2), axis(3)];

    const [mx, my] = applyStick(move[0], move[1], settings);
    const [lx, ly] = applyStick(look[0], look[1], settings);

    const button = (i: number) => pad.buttons[i];
    // Triggers are analogue on XInput; `value` is the pull amount.
    const lt = button(BTN_LT)?.value ?? 0;
    const rt = button(BTN_RT)?.value ?? 0;
    const lb = button(BTN_LB)?.pressed ?? false;
    const rb = button(BTN_RB)?.pressed ?? false;

    const framePressed = button(BTN_Y)?.pressed ?? false;
    const frameEdge = framePressed && !this.lastFrameButton;
    this.lastFrameButton = framePressed;

    const deg = (Math.PI / 180) * settings.lookSpeed * dt;
    return {
      connected: true,
      id: pad.id,
      strafe: mx,
      // Sticks report up as negative, which is the opposite of "forward".
      forward: -my,
      rise: rt - lt,
      yawDelta: -lx * deg,
      pitchDelta: -ly * deg * (settings.invertY ? -1 : 1),
      // Shoulders are boost and brake, mirroring Shift and Alt on the keyboard.
      speedScale: (rb ? 6 : 1) * (lb ? 0.15 : 1) * (button(BTN_A)?.pressed ? 3 : 1),
      framePressed: frameEdge,
      zoom: rt - lt,
    };
  }

  /**
   * Choose a pad and stay with it.
   *
   * Sticking to one index matters: a wireless pad plus a connected controller
   * that reports all-zero axes would otherwise cancel each other out depending on
   * enumeration order.
   */
  private pick(deviceId: string | null): Gamepad | null {
    const pads = readPads();
    if (this.activeIndex !== null) {
      const held = pads[this.activeIndex];
      // Re-checked every frame, not just when the pad was chosen: the settings
      // can change under us, and a device that stops qualifying has to be let go
      // rather than held because it was acceptable when it was picked.
      if (held?.connected && isUsablePad(held, deviceId)) return held;
      this.activeIndex = null;
    }
    // Prefer a pad that is actually being touched, so an idle second pad never
    // becomes the active one.
    let fallback: Gamepad | null = null;
    for (const pad of pads) {
      if (!pad?.connected || !isUsablePad(pad, deviceId)) continue;
      fallback ??= pad;
      if (isActive(pad)) {
        this.activeIndex = pad.index;
        return pad;
      }
    }
    if (fallback) this.activeIndex = fallback.index;
    return fallback;
  }
}

function isActive(pad: Gamepad): boolean {
  for (const a of pad.axes) if (Math.abs(a) > 0.25) return true;
  for (const b of pad.buttons) if (b.pressed || b.value > 0.25) return true;
  return false;
}

/**
 * Radial deadzone plus response curve.
 *
 * Radial rather than per-axis: a per-axis deadzone lets a diagonal push through
 * on one axis while the other is still suppressed, which makes the camera drift
 * sideways when you meant to go straight.
 */
export function applyStick(
  x: number,
  y: number,
  settings: Pick<GamepadSettings, 'deadzone' | 'curve'>,
): [number, number] {
  const mag = Math.hypot(x, y);
  const dz = Math.max(0, Math.min(0.95, settings.deadzone));
  if (mag <= dz || mag === 0) return [0, 0];
  // Rescale so the deadzone edge is 0 and the rim is still exactly 1.
  const scaled = Math.min(1, (mag - dz) / (1 - dz));
  const shaped = Math.pow(scaled, Math.max(1, settings.curve));
  const k = shaped / mag;
  return [x * k, y * k];
}
