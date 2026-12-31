/** Before every test file: the user's own folders are out of reach, and a file that tried to change them fails (`own-folders-guard.mjs`); waits are patient. */
import { afterAll, vi } from 'vitest';
import { jsonFiles } from './json-from-disk.mjs';
import { tried } from './own-folders-guard.mjs';

globalThis.__heat3dJsonFiles = jsonFiles;

// Vitest gives up on a wait after one second, which a busy PC overruns. A wait that never ends still ends its test.
for (const wait of ['waitFor', 'waitUntil']) {
  const own = vi[wait];
  if (!own.patient) vi[wait] = Object.assign((fn, options) => own(fn, { timeout: 300_000, ...(typeof options === 'number' ? { timeout: options } : options) }), { patient: true });
}

afterAll(() => {
  if (tried.length) throw new Error(`the tests tried to change the user's own folders: ${tried.join(', ')}`);
});
