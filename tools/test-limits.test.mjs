import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { sourceFiles } from './source-files.mjs';

/** What `vite.config.ts` gives every test. */
const ALL = 600_000;

it('no test has a shorter time limit of its own: it would fail on a busy PC without anything being wrong', () => {
  const files = [
    ...sourceFiles({ tests: true }).filter((f) => /\.test\.tsx?$/.test(f.rel)),
    ...readdirSync('tools').filter((f) => f.endsWith('.test.mjs')).map((rel) => ({ rel, text: readFileSync(join('tools', rel), 'utf8') })),
  ].filter((f) => !f.text.includes("from 'node:test'"));
  const limits = [/^ *(?:it|test|beforeAll|beforeEach|afterAll|afterEach)\b.*, ?(\d[\d_]*)\);\r?$/gm, /^ *\}, ?(\d[\d_]*)\);\r?$/gm, /\b(?:it|test|describe)\b.*\{ timeout: ?(\d[\d_]*) \}, (?:async )?\(/g, /\b(?:test|hook)Timeout: ?(\d[\d_]*)/g, /^ *(?:await |return )?vi\.wait(?:For|Until)\(.*\{ timeout: ?(\d[\d_]*).*$/gm];
  const short = files.flatMap(({ rel, text }) =>
    // Below a second it is something else: a `setTimeout`, a `reduce`.
    limits.flatMap((r) => [...text.matchAll(r)].filter((m) => Number(m[1].replaceAll('_', '')) < ALL && Number(m[1].replaceAll('_', '')) >= 1000).map((m) => `${rel}: ${m[0].trim()}`)),
  );
  expect(short).toEqual([]);
});

it('a wait goes on for more than the one second vitest gives it', async () => {
  const start = Date.now();
  await vi.waitFor(() => expect(Date.now() - start).toBeGreaterThan(1200));
});
