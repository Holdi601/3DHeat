/** A new dataset's framing takes some frames: it never takes the camera from where it was placed meanwhile. */

import { beforeEach, expect, it, vi } from 'vitest';
import { Engine } from './engine';

const BOX = { minX: 0, maxX: 1200, minY: 0, maxY: 10, minZ: 0, maxZ: 600 };

interface Framing {
  framing: unknown;
  stepFraming(s: unknown): void;
  setCameraPose(p: object | null, f: object | null): void;
}

let frame: ReturnType<typeof vi.fn>;
let e: Framing;
let camera: { speed: number; position: { x: number } };
const s = { camera: { fov: 60, flySpeed: 1 } };

beforeEach(() => {
  frame = vi.fn();
  camera = { frame, speed: 1, position: { x: 0, set(this: { x: number }, x: number) { this.x = x; } } } as never;
  const dataset = {};
  function* steps() {
    // Longer than a frame's share.
    const until = performance.now() + 5;
    while (performance.now() < until);
    yield;
    return BOX;
  }
  e = Object.assign(Object.create(Engine.prototype), { dataset, camera, framing: { dataset, steps: steps() }, mirrorPoint: (x: number, y: number, z: number) => ({ x, y, z }), toDisplay: (b: unknown) => b, invalidate: () => {} });
});

it('frames the action once its box is there', () => {
  e.stepFraming(s);
  expect(frame).not.toHaveBeenCalled();
  e.stepFraming(s);
  expect(frame).toHaveBeenCalledOnce();
  expect(camera.speed).toBe(100);
  expect(e.framing).toBeNull();
});

it('leaves a camera placed meanwhile where it is', () => {
  e.stepFraming(s);
  e.setCameraPose({ x: 7, y: 8, z: 9 }, null);
  e.stepFraming(s);
  expect(frame).not.toHaveBeenCalled();
  expect(camera.position.x).toBe(7);
  expect(camera.speed).toBe(100);
});
