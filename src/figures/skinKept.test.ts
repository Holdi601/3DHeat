/**
 * Atlases are kept compressed in the browser's cache by their model's version only (`skinWorker.ts` `KEPT`): a change
 * to how an atlas is made does not reach anyone who has one kept unless the cache's name changes with it. Without that,
 * the alpha-weighted hair levels (2026-12-22) never showed in an app that had seen the operators before. This test
 * ties the name to the code that makes the atlas: change the code, bump `KEPT`, then write the new fingerprint here.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { KEPT } from './skinWorker';

/** The code without its comments and spacing: words about it may change freely. */
function code(file: string): string {
  return readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\s+/g, '');
}

const MADE_BY = ['./skinWorker.ts', './bc7.ts', './skinLayout.ts'];

describe('kept atlases', () => {
  it('have a cache name that changes with how they are made', () => {
    // The KEPT line itself is not part of the fingerprint. (a9125f6f: `build` renamed `makeAtlas` and exported, atlases as before: KEPT stays.)
    const all = MADE_BY.map((f) => code(f).replace(/exportconstKEPT='[^']*';/, '')).join('\n');
    const print = createHash('sha256').update(all).digest('hex').slice(0, 16);
    expect({ KEPT, print }, 'atlas code changed: bump KEPT in skinWorker.ts, then write the new print here').toEqual({ KEPT: '3dheat-atlas-bc7-2', print: 'a9125f6fb4d8d654' });
  });
});
