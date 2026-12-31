/** Before every test file: the user's own folders are out of reach, and a file that tried to change them fails (`own-folders-guard.mjs`). */
import { afterAll } from 'vitest';
import { tried } from './own-folders-guard.mjs';

afterAll(() => {
  if (tried.length) throw new Error(`the tests tried to change the user's own folders: ${tried.join(', ')}`);
});
