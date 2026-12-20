// A marking tool in hand never takes the camera (user 2026-12-20: with the session pen in hand the camera
// could not fly). The camera is attached to a stand-in canvas with the engine's press filter
// (`toolTakesPress`), a tool in hand, and every camera input is fed: keys, right drag, middle drag, Shift+left
// drag, the wheel. The camera moves each time and no mark is begun; only the plain left button draws.

import { afterEach, describe, expect, it } from 'vitest';
import { FlyCamera } from '../render/camera';
import { setViewElement } from '../ui/viewKeys';
import { plainLeft, toolTakesPress } from './press';

const W = 1600;
const H = 900;
const ASPECT = W / H;
type Listener = (e: unknown) => void;

function settle(cam: FlyCamera, dt = 0): void {
  cam.update(dt, ASPECT, 60, 0.05, 40_000);
}

/** A camera on a stand-in canvas, its press filter the engine's with a marking tool in hand (or the board's Draw). */
function rig(opts: { tab: string; marking: boolean; boardTool?: string; preset?: string }) {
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
  // What the marking tools were handed: every press the filter let through to the tool.
  const marks: string[] = [];
  cam.pressFilter = (e) => {
    const take = toolTakesPress(e, opts.marking, opts.tab, opts.boardTool ?? 'select');
    if (take) marks.push(`down ${e.button}`);
    return take;
  };
  const off = cam.attach(canvas);
  if (opts.preset) cam.setPreset(opts.preset);
  cam.position.set(0, 400, 0);
  cam.orthoHeight = 1000;
  settle(cam);
  const fire = (type: string, e: Record<string, unknown>) => {
    for (const fn of on.get(type) ?? [])
      fn({ preventDefault() {}, stopPropagation() {}, timeStamp: 0, button: 0, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, deltaX: 0, deltaY: 0, deltaMode: 0, target: null, ...e });
  };
  const drag = (button: number, mods: Record<string, unknown> = {}) => {
    fire('mousedown', { button, clientX: 800, clientY: 450, ...mods });
    for (let i = 1; i <= 10; i++) fire('mousemove', { clientX: 800 + i * 25, clientY: 450 + i * 10, movementX: 25, movementY: 10, ...mods });
    fire('mouseup', { button, ...mods });
    settle(cam);
  };
  const pose = () => [cam.position.x, cam.position.y, cam.position.z, cam.yawDegrees, cam.pitchDegrees, cam.orthoHeight].map((v) => Math.round(v * 1000) / 1000).join(',');
  const detach = () => {
    off();
    setViewElement(null);
    if (!hadWin) delete g.window;
    if (!hadDoc) delete g.document;
  };
  return { cam, fire, drag, pose, marks, detach };
}

let cleanup: (() => void) | null = null;
afterEach(() => {
  cleanup?.();
  cleanup = null;
});

describe('a drawing tool in hand leaves the camera all its input', () => {
  const cases = [
    { tab: 'match', marking: true, what: 'a marking tool on the Match tab' },
    { tab: 'heat', marking: true, what: 'a marking tool on the Heatmap tab' },
    { tab: 'race', marking: true, what: 'a marking tool on the Race analysis tab' },
    { tab: 'vehicle', marking: true, what: 'a marking tool on the Vehicles tab' },
    { tab: 'plan', marking: false, boardTool: 'draw', what: "the tactics board's Draw" },
  ];
  for (const c of cases) {
    it(`${c.what}: W flies, right and Shift+left drags look, the wheel zooms - and none of them draws`, () => {
      const r = rig(c);
      cleanup = r.detach;
      let before = r.pose();
      r.fire('keydown', { code: 'KeyW' });
      settle(r.cam, 0.5);
      r.fire('keyup', { code: 'KeyW' });
      expect(r.pose()).not.toBe(before);
      before = r.pose();
      r.drag(2);
      expect(r.pose()).not.toBe(before);
      before = r.pose();
      r.drag(0, { shiftKey: true });
      expect(r.pose()).not.toBe(before);
      before = r.pose();
      r.drag(0, { altKey: true });
      expect(r.pose()).not.toBe(before);
      before = r.pose();
      r.fire('wheel', { deltaY: -120, clientX: 800, clientY: 450 });
      settle(r.cam, 0.2);
      expect(r.pose()).not.toBe(before);
      expect(r.marks).toEqual([]);
      // The plain left button is the tool's: the camera stays where it is.
      before = r.pose();
      r.drag(0);
      expect(r.pose()).toBe(before);
      expect(r.marks).toEqual(['down 0']);
    });
  }

  it('in the isometric and top views: the middle button and the keys move the map, the left button draws', () => {
    for (const preset of ['Iso NE', 'Top']) {
      const r = rig({ tab: 'match', marking: true, preset });
      let before = r.pose();
      r.drag(1);
      expect(r.pose()).not.toBe(before);
      before = r.pose();
      r.fire('keydown', { code: 'KeyD' });
      settle(r.cam, 0.5);
      r.fire('keyup', { code: 'KeyD' });
      expect(r.pose()).not.toBe(before);
      before = r.pose();
      r.drag(0);
      expect(r.pose()).toBe(before);
      expect(r.marks).toEqual(['down 0']);
      r.detach();
    }
  });

  it('with no tool in hand the left button is the camera’s (and a click a pick)', () => {
    const r = rig({ tab: 'match', marking: false });
    cleanup = r.detach;
    const before = r.pose();
    r.drag(0);
    expect(r.pose()).not.toBe(before);
    expect(r.marks).toEqual([]);
  });

  it('only the plain left button counts as drawing', () => {
    const e = (o: Partial<MouseEvent>) => ({ button: 0, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, ...o });
    expect(plainLeft(e({}))).toBe(true);
    for (const o of [{ button: 1 }, { button: 2 }, { shiftKey: true }, { ctrlKey: true }, { altKey: true }, { metaKey: true }]) expect(plainLeft(e(o))).toBe(false);
    // The board's Select keeps its Shift+drag box; its Draw draws only with the plain button.
    expect(toolTakesPress(e({ shiftKey: true }), false, 'plan', 'select')).toBe(true);
    expect(toolTakesPress(e({ shiftKey: true }), false, 'plan', 'draw')).toBe(false);
    expect(toolTakesPress(e({}), false, 'plan', 'draw')).toBe(true);
    expect(toolTakesPress(e({}), false, 'match', 'draw')).toBe(false);
  });
});
