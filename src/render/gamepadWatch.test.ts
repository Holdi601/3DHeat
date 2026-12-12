import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_GAMEPAD, GamepadReader, knownPads, PAD_IDLE_AFTER_MS, PAD_IDLE_EVERY_MS, readPads, resetPadWatch, usablePadKnown } from './gamepad';

/**
 * `navigator.getGamepads` can wait on the browser for 70-110 ms in the desktop
 * app; asked every frame while any HID device with axes (a HOTAS) was plugged
 * in, that was a dropped frame each time. These count the calls.
 */
function pad(index: number, id: string, mapping: string, axes = [0, 0, 0, 0], pressed = false): Gamepad {
  return {
    id,
    index,
    connected: true,
    mapping,
    axes,
    buttons: Array.from({ length: 17 }, () => ({ pressed, touched: false, value: pressed ? 1 : 0 })),
    timestamp: 0,
    vibrationActuator: null,
  } as unknown as Gamepad;
}
const HOTAS = 'VKB-Sim Gunfighter (Vendor: 231d Product: 0125)';
const stick = () => pad(0, HOTAS, '', [-1, 1, 0, 0]);
const xbox = (axes = [0, 0, 0, 0], pressed = false) => pad(1, 'Xbox Controller (STANDARD GAMEPAD)', 'standard', axes, pressed);

let pads: Array<Gamepad | null> = [];
let calls = 0;
let win: EventTarget;
const saved: Record<string, PropertyDescriptor | undefined> = {};

beforeEach(() => {
  calls = 0;
  pads = [];
  win = new EventTarget();
  for (const k of ['window', 'navigator']) saved[k] = Object.getOwnPropertyDescriptor(globalThis, k);
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'navigator', {
    value: {
      getGamepads: () => {
        calls++;
        return pads;
      },
    },
    configurable: true,
    writable: true,
  });
  // Listening on this window from now.
  resetPadWatch();
});

afterEach(() => {
  for (const k of ['window', 'navigator']) {
    if (saved[k]) Object.defineProperty(globalThis, k, saved[k]!);
    else delete (globalThis as Record<string, unknown>)[k];
  }
  resetPadWatch();
});

/** The browser's event for a device (a real one carries the device). */
function plugged(g: Gamepad, type = 'gamepadconnected'): void {
  win.dispatchEvent(Object.assign(new Event(type), { gamepad: g }));
}

describe('the pads are asked only when one can move the camera', () => {
  it('nothing plugged in: the frame never asks', () => {
    const r = new GamepadReader();
    for (let i = 0; i < 100; i++) r.read(1 / 60, DEFAULT_GAMEPAD);
    expect(calls).toBe(0);
  });

  it('a HOTAS alone (was: asked every frame, 70-110 ms stalls in the app): never asked, but listed', () => {
    pads = [stick()];
    plugged(stick());
    const r = new GamepadReader();
    for (let i = 0; i < 100; i++) expect(r.read(1 / 60, DEFAULT_GAMEPAD).connected).toBe(false);
    expect(calls).toBe(0);
    expect(knownPads().map((p) => p.id)).toEqual([HOTAS]);
    expect(usablePadKnown(null)).toBe(false);
    // Named in the settings, it is read.
    expect(usablePadKnown(HOTAS)).toBe(true);
    expect(r.read(1 / 60, { ...DEFAULT_GAMEPAD, deviceId: HOTAS }).id).toBe(HOTAS);
    expect(calls).toBe(1);
  });

  it('a standard pad is read and still flies the camera; unplugged, the asking stops', () => {
    pads = [stick(), xbox([0, -1, 0, 0])];
    plugged(stick());
    plugged(xbox());
    const got = new GamepadReader().read(1 / 60, DEFAULT_GAMEPAD);
    expect(got.connected).toBe(true);
    expect(got.forward).toBeGreaterThan(0);
    plugged(xbox(), 'gamepaddisconnected');
    pads = [stick()];
    const before = calls;
    const r = new GamepadReader();
    for (let i = 0; i < 20; i++) r.read(1 / 60, DEFAULT_GAMEPAD);
    expect(calls).toBe(before);
  });

  it('an event without its device (a page stand-in) is learnt from one look, not from the frames', () => {
    pads = [xbox()];
    win.dispatchEvent(new Event('gamepadconnected'));
    expect(calls).toBe(1);
    expect(usablePadKnown(null)).toBe(true);
  });
});

describe('one answer a frame, fewer while the pad rests', () => {
  it('readers in the same frame share one call', () => {
    pads = [xbox([0.5, 0, 0, 0])];
    plugged(xbox());
    readPads(1000);
    readPads(1001);
    readPads(1002);
    expect(calls).toBe(1);
  });

  it('a resting pad is asked at most every 150 ms; a touch makes it every frame again', () => {
    pads = [xbox()];
    plugged(xbox());
    // Plugged in just now counts as touched: every frame for the first seconds.
    const t0 = 10_000 + PAD_IDLE_AFTER_MS;
    calls = 0;
    // 3 s of 60 fps at rest, starting after the idle time.
    for (let t = t0; t < t0 + 3000; t += 1000 / 60) readPads(t);
    expect(calls).toBeLessThanOrEqual(Math.ceil(3000 / PAD_IDLE_EVERY_MS) + 1);
    expect(calls).toBeGreaterThanOrEqual(Math.floor(3000 / PAD_IDLE_EVERY_MS) - 1);
    // A press: seen within 150 ms, then read every frame.
    pads = [xbox([0, 0, 0, 0], true)];
    let t = t0 + 3000;
    const pressedAt = t;
    while (!readPads(t)[0]?.buttons[0].pressed) t += 1000 / 60;
    expect(t - pressedAt).toBeLessThanOrEqual(PAD_IDLE_EVERY_MS);
    calls = 0;
    for (let i = 0; i < 60; i++) readPads((t += 1000 / 60));
    expect(calls).toBe(60);
  });

  it('a gentle push (above the deadzone, below a hard press) keeps it every frame', () => {
    pads = [xbox([0.15, 0, 0, 0])];
    plugged(xbox());
    let t = 50_000;
    readPads(t);
    calls = 0;
    for (let i = 0; i < 60; i++) readPads((t += 1000 / 60));
    expect(calls).toBe(60);
  });
});
