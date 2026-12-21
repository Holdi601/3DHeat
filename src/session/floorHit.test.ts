import { describe, expect, it } from 'vitest';
import { floorHit } from './presence';

describe('where a stroke lands without a level', () => {
  const down = { x: 0, y: -1, z: 1 };

  it("is on the floor of the data, also under zero (the pen did nothing over a Squad recording's units)", () => {
    expect(floorHit({ origin: { x: 0, y: -20, z: 0 }, dir: down }, -25)).toEqual({ x: 0, y: -25, z: 5 });
  });

  it('is nowhere for a ray that never meets it', () => {
    expect(floorHit({ origin: { x: 0, y: -20, z: 0 }, dir: down }, 0)).toBeNull();
    expect(floorHit({ origin: { x: 0, y: 5, z: 0 }, dir: { x: 1, y: 0, z: 0 } }, 0)).toBeNull();
  });
});
