import { expect, it } from 'vitest';
import { saidLater, sayLater } from './LibrarySetup';

// "Where should your library be?" came back at every start after "Not now" (2026-12-31).
it('"Not now" is remembered, and blocked storage only asks again', () => {
  const kept = new Map<string, string>();
  const s = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) } as Storage;
  expect(saidLater(s)).toBe(false);
  sayLater(s);
  expect(saidLater(s)).toBe(true);
  const blocked = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } } as unknown as Storage;
  sayLater(blocked);
  expect(saidLater(blocked)).toBe(false);
});
