import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The engine reads the page's layout (an element's size or place) only where the layout is fresh or a person's
 * input asks: a read in the frame forces the browser to lay out the whole page whenever React has just changed it.
 * In the app that was 13 ms of the frame a level arrived in (`resizeCanvas` reading the canvas's size each frame);
 * the size now comes from a ResizeObserver (`readCssSize`) and the frame takes it from `cssSize()`.
 */
describe('layout reads in the engine', () => {
  const lines = readFileSync(join(__dirname, 'engine.ts'), 'utf8').split(/\r?\n/);
  const read = /\b(clientWidth|clientHeight|getBoundingClientRect|offsetWidth|offsetHeight|offsetTop|offsetLeft|getComputedStyle)\b/;
  const method = /^ {2}(?:(?:private|public|protected|static|async|readonly|get|set)\s+)*([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\(.*$/;
  /** The method each read is in. */
  const where = lines.flatMap((l, i) => {
    if (!read.test(l) || /^\s*(\/\/|\*|\/\*)/.test(l)) return [];
    let j = i;
    while (j >= 0 && !method.test(lines[j])) j--;
    return [j >= 0 ? lines[j].match(method)![1] : '?'];
  });

  it('only in the size observer, its first-frame stand-in, and input handlers', () => {
    // readCssSize: the observer's callback. cssSize/resizeCanvas: before the observer's first answer only.
    // The rest answer a click, a drag or a framing a person asked for, never the frame.
    // leftInset: what covers the view's left edge, read by frameDataset and frameAround (a framing asked for).
    const allowed = new Set(['readCssSize', 'cssSize', 'resizeCanvas', 'attachVolumeInput', 'attachMeasureInput', 'frameDataset', 'leftInset', 'pickAt']);
    expect(where.filter((m) => !allowed.has(m))).toEqual([]);
  });

  it('resizeCanvas reads the canvas only until the observer has answered', () => {
    const start = lines.findIndex((l) => /^ {2}private resizeCanvas\(/.test(l));
    const end = lines.findIndex((l, i) => i > start && /^ {2}\}/.test(l));
    const body = lines.slice(start, end).join('\n');
    expect(body).toMatch(/new ResizeObserver/);
    expect(body).toMatch(/if \(!this\.sizeKnown\) \{\s*this\.cssW = this\.canvas\.clientWidth;/);
    expect((body.match(/clientWidth/g) ?? []).length).toBe(1);
  });
});
