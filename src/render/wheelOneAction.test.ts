// Every mouse input on the view does one thing (user 2026-12-20: "the wheel zooms and changes the speed,
// still an input conflict"). The fly camera is attached to a stand-in canvas and fed the wheel plain and with
// each modifier, and the drags of each button, in perspective, top and isometric views and with the wheel
// set to zoom or to speed. Each time exactly one of these changes: where the camera is or looks (a zoom, a
// pan, a turn), the fly speed, the cut of a parallel view's front. Never two.
//
// The page's input is the native viewport's too: the desktop app draws its picture under the page and sends
// no input of its own (native/ has no wheel or mouse handling), so this covers both.

import { afterEach, describe, expect, it } from 'vitest';
import { FlyCamera, type WheelAction } from './camera';
import { setViewElement } from '../ui/viewKeys';
import { storeysAt } from '../cut/storeys';
import { useStore } from '../state/store';
import { useCut } from '../ui/docks/cut';
import { installCutKeys } from '../ui/docks/cutKeys';
import { useShell } from '../ui/shell/shellStore';

const W = 1600;
const H = 900;
type Listener = (e: unknown) => void;

/** `first`: listeners of the window's own, heard before the view's (the capture phase); one that stops the event keeps it from the camera. */
function rig(preset: string | null, wheel: WheelAction, first?: () => void) {
  const cam = new FlyCamera();
  const on = new Map<string, Listener[]>();
  const add = (type: string, fn: Listener) => on.set(type, [...(on.get(type) ?? []), fn]);
  const canvas = {
    addEventListener: add,
    removeEventListener() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: W, height: H }),
    clientWidth: W,
    clientHeight: H,
    style: { touchAction: '' },
    setPointerCapture() {},
    requestPointerLock() {},
  } as unknown as HTMLCanvasElement;
  const g = globalThis as unknown as { window?: unknown; document?: unknown; HTMLInputElement?: unknown; HTMLTextAreaElement?: unknown };
  g.HTMLInputElement ??= class {};
  g.HTMLTextAreaElement ??= class {};
  const hadWin = 'window' in g;
  const hadDoc = 'document' in g;
  if (!hadWin) g.window = { addEventListener: add, removeEventListener() {} };
  if (!hadDoc) g.document = { addEventListener() {}, removeEventListener() {}, activeElement: canvas, pointerLockElement: null };
  setViewElement(canvas);
  first?.();
  const off = cam.attach(canvas);
  if (preset) cam.setPreset(preset);
  cam.wheelAction = wheel;
  cam.position.set(0, 400, 0);
  cam.orthoHeight = 1000;
  cam.speed = 100;
  cam.update(0, W / H, 60, 0.05, 40_000);
  const fire = (type: string, e: Record<string, unknown>) => {
    let stopped = false;
    for (const fn of on.get(type) ?? [])
      if (!stopped)
        fn({ preventDefault() {}, stopPropagation: () => void (stopped = true), timeStamp: 0, button: 0, buttons: 0, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, deltaX: 0, deltaY: 0, deltaMode: 0, clientX: 800, clientY: 450, target: canvas, ...e });
  };
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  /** What the camera is now, in the three things an input may change. */
  const state = () => ({
    view: [cam.position.x, cam.position.y, cam.position.z, cam.yawDegrees, cam.pitchDegrees, cam.orthoHeight].map(r3).join(','),
    speed: r3(cam.speed),
  });
  const changed = (input: () => void) => {
    const a = state();
    // The cut is measured on the scene each update (none here): what the input asked is the camera's flag.
    cam.cutChanged = false;
    input();
    const cut = cam.cutChanged;
    cam.update(0.1, W / H, 60, 0.05, 40_000);
    const b = state();
    return [...(Object.keys(a) as (keyof typeof a)[]).filter((k) => a[k] !== b[k]), ...(cut ? ['cut'] : [])];
  };
  const detach = () => {
    off();
    setViewElement(null);
    if (!hadWin) delete g.window;
    if (!hadDoc) delete g.document;
  };
  return { cam, fire, changed, detach };
}

const MODS: Record<string, Record<string, unknown>> = {
  plain: {},
  Shift: { shiftKey: true },
  Ctrl: { ctrlKey: true },
  Alt: { altKey: true },
};
const VIEWS: [string, string | null][] = [
  ['perspective', null],
  ['top', 'Top'],
  ['isometric', 'Iso NE'],
];

let cleanup: (() => void) | null = null;
afterEach(() => {
  cleanup?.();
  cleanup = null;
});

describe('one mouse input, one action', () => {
  for (const [view, preset] of VIEWS)
    for (const wheel of ['zoom', 'speed'] as WheelAction[])
      for (const [mod, keys] of Object.entries(MODS))
        it(`${view}, wheel set to ${wheel}: ${mod} wheel does exactly one thing`, () => {
          const r = rig(preset, wheel);
          cleanup = r.detach;
          // Ctrl held on the keyboard (a pinch says Ctrl with no key down).
          if (keys.ctrlKey) r.fire('keydown', { key: 'Control', code: 'ControlLeft', ctrlKey: true });
          // Chromium on Windows turns Shift+wheel into a sideways scroll.
          // A notch towards the user: with Ctrl in a parallel view that cuts in (away from it, with no cut
          // yet, there is nothing to undo).
          const delta = keys.shiftKey ? { deltaX: 100 } : { deltaY: keys.ctrlKey ? -100 : 100 };
          const what = r.changed(() => r.fire('wheel', { ...keys, ...delta }));
          if (keys.ctrlKey) r.fire('keyup', { key: 'Control', code: 'ControlLeft' });
          expect(what.length, `${what.join(' + ') || 'nothing'}`).toBe(1);
        });

  it('the plain wheel zooms and leaves the fly speed alone in every view (the default)', () => {
    for (const [, preset] of VIEWS) {
      const r = rig(preset, 'zoom');
      expect(r.changed(() => r.fire('wheel', { deltaY: -100 }))).toEqual(['view']);
      expect(r.changed(() => r.fire('wheel', { deltaY: 300 }))).toEqual(['view']);
      r.detach();
    }
  });

  it('Ctrl (held on the keyboard) with the wheel sets the fly speed in perspective, and only that', () => {
    const r = rig(null, 'zoom');
    cleanup = r.detach;
    r.fire('keydown', { key: 'Control', code: 'ControlLeft', ctrlKey: true });
    expect(r.changed(() => r.fire('wheel', { ctrlKey: true, deltaY: 100 }))).toEqual(['speed']);
    expect(r.changed(() => r.fire('wheel', { ctrlKey: true, deltaY: -100 }))).toEqual(['speed']);
    r.fire('keyup', { key: 'Control', code: 'ControlLeft' });
    // A trackpad's pinch says Ctrl with no key down: a zoom.
    expect(r.changed(() => r.fire('wheel', { ctrlKey: true, deltaY: -100 }))).toEqual(['view']);
  });

  it('Shift or Alt held to fly fast or slow: the wheel still zooms and never sets the speed (user 2026-12-20)', () => {
    for (const [, preset] of VIEWS) {
      const r = rig(preset, 'zoom');
      // Chromium on Windows: Shift turns the notch sideways.
      expect(r.changed(() => r.fire('wheel', { shiftKey: true, deltaX: -100 }))).toEqual(['view']);
      expect(r.changed(() => r.fire('wheel', { altKey: true, deltaY: -100 }))).toEqual(['view']);
      // Flying forward with Shift held and zooming meanwhile: the speed stays.
      const speed = r.cam.speed;
      r.fire('keydown', { key: 'Shift', code: 'ShiftLeft', shiftKey: true });
      r.fire('wheel', { shiftKey: true, deltaX: -100 });
      r.fire('keyup', { key: 'Shift', code: 'ShiftLeft' });
      expect(r.cam.speed).toBe(speed);
      r.detach();
    }
  });

  it('the cut key held: the wheel is the cut\'s alone, with every modifier and in every view', () => {
    const layout = useShell.getState().layout;
    useShell.setState({ layout: 'docks' });
    useCut.setState({ place: { storeys: storeysAt([{ floor: 0 }, { floor: 3 }, { floor: 6 }], 1), minY: 0, maxY: 9, unitsPerMetre: 1, heights: null, outside: null } });
    const cutAt = () => JSON.stringify(useStore.getState().slice);
    for (const [, preset] of VIEWS)
      for (const keys of Object.values(MODS)) {
        useStore.getState().patchSlice({ enabled: true, center: 4.5, thickness: 3 });
        const r = rig(preset, 'zoom', installCutKeys);
        r.fire('keydown', { key: 'Dead', code: 'Backquote' });
        const was = cutAt();
        expect(r.changed(() => r.fire('wheel', { ...keys, deltaY: -100 }))).toEqual([]);
        expect(cutAt()).not.toBe(was);
        r.fire('keyup', { key: 'Dead', code: 'Backquote' });
        const now = cutAt();
        expect(r.changed(() => r.fire('wheel', { deltaY: 100 }))).toEqual(['view']);
        expect(cutAt()).toBe(now);
        r.detach();
      }
    useCut.setState({ place: null });
    useShell.setState({ layout });
  });

  it('with the wheel set to the speed, Ctrl+wheel is the zoom', () => {
    const r = rig(null, 'speed');
    cleanup = r.detach;
    expect(r.changed(() => r.fire('wheel', { deltaY: 100 }))).toEqual(['speed']);
    r.fire('keydown', { key: 'Control', code: 'ControlLeft', ctrlKey: true });
    expect(r.changed(() => r.fire('wheel', { ctrlKey: true, deltaY: -100 }))).toEqual(['view']);
  });

  for (const [view, preset] of VIEWS)
    it(`${view}: each button's drag, plain or with a modifier, does one thing and never sets the speed`, () => {
      for (const button of [0, 1, 2])
        for (const [mod, keys] of Object.entries(MODS)) {
          const r = rig(preset, 'zoom');
          const what = r.changed(() => {
            r.fire('mousedown', { button, ...keys });
            for (let i = 1; i <= 6; i++) r.fire('mousemove', { buttons: 1 << [0, 2, 1][button], clientX: 800 + i * 20, clientY: 450 + i * 8, movementX: 20, movementY: 8, ...keys });
            r.fire('mouseup', { button, ...keys });
          });
          r.detach();
          expect(what.length <= 1 && !what.includes('speed'), `${view} button ${button} ${mod}: ${what.join(' + ')}`).toBe(true);
        }
    });
});
