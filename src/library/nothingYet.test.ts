/** The way to the first folder shows until something is found: 2026-12-31 the library's own two empty folders hid it, and a new user stood before "Nothing here fits what you asked for". */
import { expect, it } from 'vitest';
import { nothingYet, type Status } from './api';

const status = (items: number, roots: number, running = false) => ({ items, roots, scan: { running } }) as Status;

it('shows the way in while there is nothing, whatever folders there are', () => {
  expect(nothingYet(status(0, 0))).toBe(true);
  expect(nothingYet(status(0, 2))).toBe(true);
  expect(nothingYet(status(1, 2))).toBe(false);
  expect(nothingYet(status(0, 1, true))).toBe(false); // still looking
  expect(nothingYet(null)).toBe(false);
});
