import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { FlyCamera } from './camera';

const box = { minX: -100, minY: 0, minZ: -100, maxX: 100, maxY: 10, maxZ: 100 };

describe('framing right of the open Cut bar (DESIGN.md R3-10)', () => {
  it('puts the middle of the bounds right of the view middle, and steps back to fit the narrower part', () => {
    const plain = new FlyCamera();
    plain.frame(box, 60, true);
    const cam = new FlyCamera();
    cam.frame(box, 60, true, { left: 0.3, aspect: 16 / 9 });
    const toMiddle = new Vector3(0, 5, 0).sub(cam.position);
    // Seen from the camera the middle lies to the right: positive along the camera's right.
    expect(toMiddle.dot(cam.right(new Vector3()))).toBeGreaterThan(0);
    // Along the view it is at least as far as without the bar.
    expect(toMiddle.dot(cam.forward(new Vector3()))).toBeGreaterThanOrEqual(new Vector3(0, 5, 0).sub(plain.position).dot(plain.forward(new Vector3())) - 1e-6);
  });
  it('frames as before with nothing over the edge', () => {
    const a = new FlyCamera();
    const b = new FlyCamera();
    a.frame(box, 60, true);
    b.frame(box, 60, true, undefined);
    expect(a.position.distanceTo(b.position)).toBe(0);
  });
});
