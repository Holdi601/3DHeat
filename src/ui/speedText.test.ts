import { expect, it } from 'vitest';
import { speedText } from './SpeedOverlay';

it('the camera\'s speed is in metres a second on a map in centimetres or inches too', () => {
  expect(speedText(1500, 0.01)).toBe(speedText(15, 1));
  expect(speedText(1500, 0.01)).toMatch(/^15/);
  expect(speedText(47_140, 0.01)).toMatch(/^471/);
  expect(speedText(47_140, 1)).toMatch(/^47[.,]14/);
});
