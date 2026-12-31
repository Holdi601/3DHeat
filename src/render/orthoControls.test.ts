// The isometric, top and elevation views (parallel projections): the mouse,
// wheel, touch and double-click controls a map has, and the cut that takes the
// front of the scene away. Real input goes through the handlers `attach`
// installs, on a stand-in canvas and window.
import { Vector3 } from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { FlyCamera, ISOMETRIC_PITCH, orthoCutPlanes, viewDepthRange } from './camera';
import { setViewElement } from '../ui/viewKeys';
import { planeBoxPolygon } from '../ui/cutOutline';
import type { Bounds } from '../state/types';

const W = 1600;
const H = 900;
const ASPECT = W / H;

function settle(cam: FlyCamera, dt = 0): void {
  cam.update(dt, ASPECT, 60, 0.05, 40_000);
}

/** Where a world point lands on the canvas, CSS pixels. */
function px(cam: FlyCamera, p: Vector3): [number, number] {
  const v = p.clone().project(cam.camera);
  return [(v.x * 0.5 + 0.5) * W, (1 - (v.y * 0.5 + 0.5)) * H];
}

/** The world point on the ground (y = 0) under a canvas point. */
function groundAt(cam: FlyCamera, x: number, y: number): Vector3 {
  const nx = (x / W) * 2 - 1;
  const ny = 1 - (y / H) * 2;
  const a = new Vector3(nx, ny, -1).unproject(cam.camera);
  const b = new Vector3(nx, ny, 1).unproject(cam.camera);
  const d = b.sub(a).normalize();
  return a.addScaledVector(d, -a.y / d.y);
}

type Listener = (e: unknown) => void;

/** A camera attached to a stand-in canvas: `fire(type, event)` delivers to what it listens for. */
function attached(preset: string): { cam: FlyCamera; fire: (type: string, e: Record<string, unknown>) => void; detach: () => void } {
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
  const off = cam.attach(canvas);
  cam.setPreset(preset);
  cam.position.set(0, 400, 0);
  cam.orthoHeight = 1000;
  settle(cam);
  const fire = (type: string, e: Record<string, unknown>) => {
    for (const fn of on.get(type) ?? []) fn({ preventDefault() {}, stopPropagation() {}, timeStamp: 0, button: 0, shiftKey: false, ctrlKey: false, deltaX: 0, deltaY: 0, deltaMode: 0, ...e });
  };
  const detach = () => {
    off();
    setViewElement(null);
    if (!hadWin) delete g.window;
    if (!hadDoc) delete g.document;
  };
  return { cam, fire, detach };
}

let cleanup: (() => void) | null = null;
afterEach(() => {
  cleanup?.();
  cleanup = null;
});

describe('dragging a parallel view', () => {
  for (const preset of ['Iso NE', 'Iso SW', 'Top']) {
    it(`${preset}: the left button drags the ground under the pointer along`, () => {
      const { cam, fire, detach } = attached(preset);
      cleanup = detach;
      const ground = groundAt(cam, 500, 600);
      fire('mousedown', { button: 0, clientX: 500, clientY: 600 });
      for (let i = 1; i <= 10; i++) fire('mousemove', { clientX: 500 + i * 30, clientY: 600 - i * 12 });
      fire('mouseup', { button: 0 });
      settle(cam);
      const [x, y] = px(cam, ground);
      expect(x).toBeCloseTo(800, 3);
      expect(y).toBeCloseTo(480, 3);
      // Neither turned nor tipped.
      expect(cam.pitchDegrees).toBeCloseTo(preset === 'Top' ? -89.9 : ISOMETRIC_PITCH, 6);
    });
  }

  it('the middle button pans too', () => {
    const { cam, fire, detach } = attached('Iso NE');
    cleanup = detach;
    const ground = groundAt(cam, 800, 450);
    fire('mousedown', { button: 1, clientX: 800, clientY: 450 });
    fire('mousemove', { clientX: 900, clientY: 450 });
    fire('mouseup', { button: 1 });
    settle(cam);
    expect(px(cam, ground)[0]).toBeCloseTo(900, 3);
  });

  it('the right button turns about what is under the middle, keeping the isometric tilt', () => {
    const { cam, fire, detach } = attached('Iso NE');
    cleanup = detach;
    const middle = groundAt(cam, W / 2, H / 2);
    cam.pivotAt = () => middle.clone();
    const yaw = cam.yawDegrees;
    fire('mousedown', { button: 2, clientX: 800, clientY: 450 });
    for (let i = 1; i <= 10; i++) fire('mousemove', { clientX: 800 + i * 20, clientY: 450 + i * 9 });
    fire('mouseup', { button: 2 });
    settle(cam);
    expect(cam.yawDegrees).not.toBeCloseTo(yaw, 1);
    expect(cam.pitchDegrees).toBeCloseTo(ISOMETRIC_PITCH, 6);
    const [x, y] = px(cam, middle);
    expect(x).toBeCloseTo(W / 2, 3);
    expect(y).toBeCloseTo(H / 2, 3);
  });

  it('a perspective view still looks around with a drag', () => {
    const { cam, fire, detach } = attached('Perspective');
    cleanup = detach;
    const pitch = cam.pitch;
    fire('mousedown', { button: 0, clientX: 800, clientY: 450 });
    fire('mousemove', { clientX: 800, clientY: 500 });
    fire('mouseup', { button: 0 });
    expect(cam.pitch).not.toBeCloseTo(pitch, 3);
  });
});

describe('the wheel and the trackpad in a parallel view', () => {
  it('zooms toward the pointer, and a pinch (Ctrl with no key held) zooms too', () => {
    const { cam, fire, detach } = attached('Iso NE');
    cleanup = detach;
    const ground = groundAt(cam, 1200, 300);
    fire('wheel', { deltaY: -200, clientX: 1200, clientY: 300 });
    fire('wheel', { deltaY: -30, ctrlKey: true, clientX: 1200, clientY: 300 });
    settle(cam);
    expect(cam.orthoHeight).toBeLessThan(1000 / 1.25 ** 2);
    const [x, y] = px(cam, ground);
    expect(x).toBeCloseTo(1200, 3);
    expect(y).toBeCloseTo(300, 3);
    expect(cam.cutOn).toBe(false);
  });

  it('a sideways scroll pans', () => {
    const { cam, fire, detach } = attached('Top');
    cleanup = detach;
    const ground = groundAt(cam, 800, 450);
    fire('wheel', { deltaX: 120, clientX: 800, clientY: 450 });
    settle(cam);
    expect(px(cam, ground)[0]).toBeCloseTo(680, 3);
    expect(cam.orthoHeight).toBe(1000);
  });
});

describe('double click and touch', () => {
  it('a double click slides that spot to the middle', () => {
    const { cam, fire, detach } = attached('Iso NE');
    cleanup = detach;
    const spot = groundAt(cam, 300, 700);
    fire('dblclick', { button: 0, clientX: 300, clientY: 700 });
    for (let i = 0; i < 60; i++) settle(cam, 1 / 60);
    const [x, y] = px(cam, spot);
    expect(x).toBeCloseTo(W / 2, 2);
    expect(y).toBeCloseTo(H / 2, 2);
  });

  it('one finger drags the map, two pinch to zoom and twist to turn', () => {
    const { cam, fire, detach } = attached('Iso NE');
    cleanup = detach;
    cam.pivotAt = () => groundAt(cam, W / 2, H / 2);
    const ground = groundAt(cam, 800, 450);
    fire('pointerdown', { pointerType: 'touch', pointerId: 1, clientX: 800, clientY: 450 });
    fire('pointermove', { pointerType: 'touch', pointerId: 1, clientX: 900, clientY: 400 });
    fire('pointerup', { pointerType: 'touch', pointerId: 1 });
    settle(cam);
    const [x, y] = px(cam, ground);
    expect(x).toBeCloseTo(900, 3);
    expect(y).toBeCloseTo(400, 3);
    const yaw = cam.yaw;
    fire('pointerdown', { pointerType: 'touch', pointerId: 2, clientX: 700, clientY: 450 });
    fire('pointerdown', { pointerType: 'touch', pointerId: 3, clientX: 900, clientY: 450 });
    // Fingers twice as far apart, and turned a little clockwise.
    fire('pointermove', { pointerType: 'touch', pointerId: 2, clientX: 600, clientY: 430 });
    fire('pointermove', { pointerType: 'touch', pointerId: 3, clientX: 1000, clientY: 470 });
    expect(cam.orthoHeight).toBeLessThan(1000);
    expect(cam.yaw).toBeGreaterThan(yaw);
    expect(cam.pitchDegrees).toBeCloseTo(ISOMETRIC_PITCH, 6);
  });
});

describe('pen and finger draw where a tool takes the press (no. 40)', () => {
  it('a pen drags like a finger; with a tool in hand one pointer leaves the map, two fingers still move it', () => {
    const { cam, fire, detach } = attached('Iso NE');
    cleanup = detach;
    cam.pivotAt = () => groundAt(cam, W / 2, H / 2);
    const ground = groundAt(cam, 800, 450);
    fire('pointerdown', { pointerType: 'pen', pointerId: 1, clientX: 800, clientY: 450 });
    fire('pointermove', { pointerType: 'pen', pointerId: 1, clientX: 900, clientY: 400 });
    fire('pointerup', { pointerType: 'pen', pointerId: 1 });
    settle(cam);
    expect(px(cam, ground)[0]).toBeCloseTo(900, 3);
    let drawing = true;
    cam.inkFilter = () => drawing;
    const before = groundAt(cam, 800, 450);
    for (const kind of ['pen', 'touch']) {
      fire('pointerdown', { pointerType: kind, pointerId: 2, clientX: 800, clientY: 450 });
      fire('pointermove', { pointerType: kind, pointerId: 2, clientX: 600, clientY: 300 });
      fire('pointerup', { pointerType: kind, pointerId: 2 });
    }
    settle(cam);
    expect(px(cam, before)[0]).toBeCloseTo(800, 3);
    // The second finger: the router lets go (drawing false) and the two pinch as ever.
    fire('pointerdown', { pointerType: 'touch', pointerId: 3, clientX: 700, clientY: 450 });
    drawing = false;
    fire('pointerdown', { pointerType: 'touch', pointerId: 4, clientX: 900, clientY: 450 });
    fire('pointermove', { pointerType: 'touch', pointerId: 3, clientX: 600, clientY: 450 });
    fire('pointermove', { pointerType: 'touch', pointerId: 4, clientX: 1000, clientY: 450 });
    expect(cam.orthoHeight).toBeLessThan(1000);
  });

  it('a palm resting beside the pen moves nothing', () => {
    const { cam, fire, detach } = attached('Iso NE');
    cleanup = detach;
    cam.inkFilter = () => true;
    const ground = groundAt(cam, 800, 450);
    fire('pointerdown', { pointerType: 'touch', pointerId: 7, clientX: 300, clientY: 700 });
    fire('pointerdown', { pointerType: 'pen', pointerId: 8, clientX: 800, clientY: 450 });
    fire('pointerdown', { pointerType: 'touch', pointerId: 9, clientX: 320, clientY: 720 });
    fire('pointermove', { pointerType: 'touch', pointerId: 7, clientX: 100, clientY: 500 });
    fire('pointermove', { pointerType: 'touch', pointerId: 9, clientX: 600, clientY: 900 });
    fire('pointermove', { pointerType: 'pen', pointerId: 8, clientX: 900, clientY: 400 });
    settle(cam);
    expect(px(cam, ground)[0]).toBeCloseTo(800, 3);
    expect(cam.orthoHeight).toBe(1000);
  });

  it('the mouse is never the router\'s', () => {
    const { cam, fire, detach } = attached('Iso NE');
    cleanup = detach;
    const ground = groundAt(cam, 800, 450);
    fire('pointerdown', { pointerType: 'mouse', pointerId: 1, clientX: 800, clientY: 450 });
    fire('pointermove', { pointerType: 'mouse', pointerId: 1, clientX: 900, clientY: 400 });
    settle(cam);
    expect(px(cam, ground)[0]).toBeCloseTo(800, 3);
  });
});

describe('the cut', () => {
  const box: Bounds = { minX: -500, minY: 0, minZ: -500, maxX: 500, maxY: 100, maxZ: 500 } as Bounds;

  it('measures what is in view, not the far corner of the map', () => {
    const cam = new FlyCamera();
    cam.setPreset('Top');
    cam.position.set(0, 1000, 0);
    // A 100 m wide picture over the middle: the box's top is the front, its floor the back.
    const r = viewDepthRange([box], cam.position, cam.yaw, cam.pitch, 50 * ASPECT, 50);
    expect(r!.lo).toBeCloseTo(900, 0);
    expect(r!.hi).toBeCloseTo(1000, 0);
    // Out of the box's footprint: nothing in view.
    cam.position.set(5000, 1000, 0);
    expect(viewDepthRange([box], cam.position, cam.yaw, cam.pitch, 50 * ASPECT, 50)).toBeNull();
  });

  it('pushes the near plane past the front, and a slice brings the far one in', () => {
    expect(orthoCutPlanes(null, 0, -5000, 5000)).toEqual({ near: -5000, far: 5000 });
    expect(orthoCutPlanes(120, 0, -5000, 5000)).toEqual({ near: 120, far: 5000 });
    expect(orthoCutPlanes(120, 30, -5000, 5000)).toEqual({ near: 120, far: 150 });
  });

  it('Ctrl with the wheel cuts, stays put in the world while the view pans, and backs out to nothing', () => {
    const { cam, fire, detach } = attached('Iso NE');
    cleanup = detach;
    cam.sceneBoxes = [box];
    cam.orthoBack = 10_000;
    settle(cam);
    fire('keydown', { key: 'Control', code: 'ControlLeft', target: null });
    for (let i = 0; i < 3; i++) fire('wheel', { deltaY: -100, ctrlKey: true, clientX: 800, clientY: 450 });
    settle(cam);
    expect(cam.cutOn).toBe(true);
    expect(cam.cut).toBeCloseTo((1000 / 25) * 3, 6);
    expect(cam.orthoHeight).toBe(1000);
    expect(cam.cutChanged).toBe(true);
    const f = cam.forward(new Vector3());
    const plane = f.dot(cam.position) + cam.camera.near;
    // Panning: the plane stays where it is in the world.
    cam.panOrthoPixels(150, -80, H);
    settle(cam);
    expect(f.dot(cam.position) + cam.camera.near).toBeCloseTo(plane, 6);
    // A point just in front of the plane is outside the clip volume, one just behind inside.
    const centre = new Vector3(0, 50, 0);
    const onPlane = centre.clone().addScaledVector(f, plane - f.dot(centre));
    expect(onPlane.clone().addScaledVector(f, -1).project(cam.camera).z).toBeLessThan(-1);
    expect(onPlane.clone().addScaledVector(f, 1).project(cam.camera).z).toBeGreaterThan(-1);
    for (let i = 0; i < 10; i++) fire('wheel', { deltaY: 100, ctrlKey: true, clientX: 800, clientY: 450 });
    settle(cam);
    expect(cam.cutOn).toBe(false);
    fire('keyup', { key: 'Control', code: 'ControlLeft' });
  });

  it('turns with the view about the middle, and ends when the view leaves the parallel projection', () => {
    const { cam, detach } = attached('Iso NE');
    cleanup = detach;
    cam.orthoBack = 10_000;
    cam.sceneBoxes = [box];
    settle(cam);
    cam.setCut(60, 0);
    settle(cam);
    expect(cam.cut).toBeCloseTo(60, 6);
    const middle = new Vector3(0, 0, 0);
    cam.pivotAt = () => middle.clone();
    const before = cam.forward(new Vector3()).dot(middle) - (cam.forward(new Vector3()).dot(cam.position) + cam.camera.near);
    cam.turnOrtho(0.7);
    settle(cam);
    const f = cam.forward(new Vector3());
    expect(f.dot(middle) - (f.dot(cam.position) + cam.camera.near)).toBeCloseTo(before, 6);
    cam.setProjection('perspective');
    settle(cam);
    expect(cam.cutOn).toBe(false);
    expect(cam.cutChanged).toBe(true);
  });

  it('outlines where it passes through the box', () => {
    const poly = planeBoxPolygon(box, [0, -1, 0], -50);
    expect(poly).toHaveLength(4);
    for (const p of poly) expect(p[1]).toBeCloseTo(50, 9);
    expect(planeBoxPolygon(box, [0, -1, 0], -500)).toEqual([]);
  });
});

describe('a session following a parallel view', () => {
  it('sends a zoom alone again, since a parallel view zooms by its height', async () => {
    const { poseMoved } = await import('../session/presence');
    const pose = { position: { x: 1, y: 2, z: 3 }, forward: { x: 0, y: -0.6, z: -0.8 }, fov: 65, aspect: 1.6, ortho: true, orthoHeight: 1000 };
    expect(poseMoved(pose, { ...pose, orthoHeight: 600 })).toBe(true);
    expect(poseMoved(pose, { ...pose })).toBe(false);
  });
});
