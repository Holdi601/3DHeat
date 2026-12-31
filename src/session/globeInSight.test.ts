import { describe, expect, it } from 'vitest';
import { inSight } from './globeLive';

const cam = (lat: number, lon: number, range: number) => ({ lat, lon, range });

describe('whether the World map shows a recording\'s area', () => {
  const area = [50, 8, 51, 9] as const; // south, west, north, east

  it('inside it or close by: yes; far off: no; from high above much of the earth is in view', () => {
    expect(inSight(cam(50.5, 8.5, 1_000), area)).toBe(true);
    expect(inSight(cam(51.02, 8.5, 1_000), area)).toBe(false); // about 2.2 km north of its edge
    expect(inSight(cam(51.02, 8.5, 5_000), area)).toBe(true);
    expect(inSight(cam(-33, 151, 20_000), area)).toBe(false);
    expect(inSight(cam(30, -20, 9_000_000), area)).toBe(true);
  });

  it('across the date line it goes the short way round', () => {
    const fiji = [-18, 179.5, -17, 180.5] as const;
    expect(inSight(cam(-17.5, -179.8, 2_000), fiji)).toBe(true);
    expect(inSight(cam(-17.5, -179.4, 20_000), fiji)).toBe(true); // about 10 km east of it
    expect(inSight(cam(-17.5, -170, 20_000), fiji)).toBe(false);
  });
});
