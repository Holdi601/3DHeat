import { describe, expect, it } from 'vitest';
import { GrowableF32, GrowableU32 } from './growable';

/**
 * A finished column must not leave its oversized buffer behind.
 *
 * The builder sizes every column from the files' row counts. When fewer rows
 * arrive (rows without a position, a pre-filter's estimate), `finish()` copies
 * each column down to length. The growable used to keep the oversized original
 * until the whole load was done, so a big load held every column twice at its
 * end - twice what the fit check had promised.
 */
describe('Growable finish lets the oversized buffer go', () => {
  it('F32: the trimmed copy becomes the backing buffer', () => {
    const g = new GrowableF32(1_000_000);
    for (let i = 0; i < 10; i++) g.push(i);
    const out = g.finish();
    expect(out.length).toBe(10);
    expect(Array.from(out)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    // Nothing of the million-slot buffer is reachable from the growable any more.
    expect(g.raw()).toBe(out);
    expect(g.raw().buffer.byteLength).toBe(40);
    // Finishing again costs nothing and gives the same column.
    expect(g.finish()).toBe(out);
  });

  it('U32: the same, and a push afterwards does not touch the finished column', () => {
    const g = new GrowableU32(4096);
    g.pushAll([7, 8, 9], 3);
    const out = g.finish();
    expect(g.raw()).toBe(out);
    expect(out.buffer.byteLength).toBe(12);
    g.push(10);
    expect(Array.from(out)).toEqual([7, 8, 9]);
    expect(g.length).toBe(4);
  });

  it('an exactly sized column is handed back without a copy', () => {
    const g = new GrowableF32(3);
    g.pushAll([1, 2, 3], 3);
    const raw = g.raw();
    expect(g.finish()).toBe(raw);
  });
});
