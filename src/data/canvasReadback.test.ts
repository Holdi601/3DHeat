import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * A 2D canvas whose picture is read back (`getImageData`, `convertToBlob`) is made a CPU one (`willReadFrequently`):
 * a GPU canvas's read is done in the browser's GPU process, which composites every page too. The surface atlas's two
 * reads (normal and roughness/metal maps, in the model worker) held it 84 and 56 ms while a 1 GB level loaded in
 * WebGL2 - dropped frames although the page's own thread was free.
 */
describe('canvas read-backs', () => {
  const root = join(__dirname, '..');
  const files: string[] = [];
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.tsx?$/.test(n) && !/\.test\.tsx?$/.test(n)) files.push(p);
    }
  };
  walk(root);

  it('every 2D context read back is a CPU one', () => {
    const bad: string[] = [];
    for (const f of files) {
      const s = readFileSync(f, 'utf8');
      const made = /const (\w+) = (?:new OffscreenCanvas\([^)]*\)|(\w+))\.getContext\(['"]2d['"]([^)]*)\)/g;
      for (let m = made.exec(s); m; m = made.exec(s)) {
        const [, ctx, canvas, opts] = m;
        // Read within the function that made it (the next lines up to a top-level close).
        const rest = s.slice(m.index, m.index + 4000);
        const end = rest.search(/\n\}|\n {6}\},\n/);
        const body = end > 0 ? rest.slice(0, end) : rest;
        const reads = body.includes(`${ctx}.getImageData(`) || (canvas !== undefined && body.includes(`${canvas}.convertToBlob(`));
        if (reads && !/willReadFrequently:\s*true/.test(opts)) bad.push(`${relative(root, f)}: ${m[0]}`);
      }
    }
    expect(bad).toEqual([]);
  }, 30_000);
});
