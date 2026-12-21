import { describe, expect, it } from 'vitest';
import { endsOf, inKilometres, moveGrip, rangeFrom, stepOf } from './rangeMath';

describe('the two-handled slider', () => {
  it('an end at the data\'s own end is open, both open is no filter, swapped ends are put right', () => {
    expect(rangeFrom(0, 100, 0, 100)).toBeNull();
    expect(rangeFrom(20, 100, 0, 100)).toEqual([20, null]);
    expect(rangeFrom(-5, 60, 0, 100)).toEqual([null, 60]);
    expect(rangeFrom(70, 30, 0, 100)).toEqual([30, 70]);
  });
  it('shows the filter\'s ends within the data', () => {
    expect(endsOf(null, 10, 90)).toEqual([10, 90]);
    expect(endsOf([null, 500], 10, 90)).toEqual([10, 90]);
    expect(endsOf([40, null], 10, 90)).toEqual([40, 90]);
  });
  it('moves one end up to the other, never past it', () => {
    expect(moveGrip('lo', [20, 60], 10, 0, 100, 1)).toEqual([30, 60]);
    expect(moveGrip('lo', [20, 60], 90, 0, 100, 1)).toEqual([60, 60]);
    expect(moveGrip('hi', [20, 60], -90, 0, 100, 1)).toEqual([20, 20]);
    expect(moveGrip('hi', [20, 60], 900, 0, 97.5, 1)).toEqual([20, 97.5]);
  });
  it('moves the window with its width kept, stopping at the data\'s ends', () => {
    expect(moveGrip('window', [20, 60], 15, 0, 100, 5)).toEqual([35, 75]);
    expect(moveGrip('window', [20, 60], 500, 0, 100, 5)).toEqual([60, 100]);
    expect(moveGrip('window', [20, 60], -500, 0, 100, 5)).toEqual([0, 40]);
  });
  it('steps in round numbers', () => {
    expect(stepOf(0, 2000)).toBe(10);
    expect(stepOf(0, 90)).toBe(0.5);
    expect(stepOf(5, 5)).toBe(1);
  });
  it('kilometres for ships and aircraft, metres for tanks and tank destroyers', () => {
    expect(inKilometres('tank_destroyer', 2000)).toBe(false);
    expect(inKilometres('Destroyer', 3000)).toBe(true);
    expect(inKilometres('fighter', 900)).toBe(true);
    expect(inKilometres('medium_tank', 1500)).toBe(false);
    expect(inKilometres('', 12_000)).toBe(true);
  });
});
