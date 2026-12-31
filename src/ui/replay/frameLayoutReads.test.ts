import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The page's overlays read no element's size or place in their frame callbacks (`useAnimationFrame`): a read there
 * makes the browser lay out the whole page whenever React has just changed it - 200 ms of the frame the Match tab
 * opened in with 17 War Thunder matches at 4K (the labels' overlay reading its own size). Sizes come from a
 * ResizeObserver, those over the whole view from `engine.viewSize()`; the hover card, measured only while a person points at a unit, is the one read left (and a colour
 * read once).
 */
const READ = /\b(clientWidth|clientHeight|getBoundingClientRect|offsetWidth|offsetHeight|offsetTop|offsetLeft|getComputedStyle)\b/;
const ALLOWED = [/const c[wh] = card\.offset(Width|Height);/, /sparkColour\.current \?\?= getComputedStyle/];

/** The bodies of a file's `useAnimationFrame(...)` callbacks. */
function frameBodies(src: string): string[] {
  const out: string[] = [];
  for (let at = src.indexOf('useAnimationFrame('); at >= 0; at = src.indexOf('useAnimationFrame(', at + 1)) {
    if (/import|function useAnimationFrame/.test(src.slice(src.lastIndexOf('\n', at), at))) continue;
    let depth = 0;
    let i = at + 'useAnimationFrame'.length;
    for (; i < src.length; i++) {
      if (src[i] === '(') depth++;
      else if (src[i] === ')' && --depth === 0) break;
    }
    out.push(src.slice(at, i));
  }
  return out;
}

describe('layout reads in the overlays', () => {
  const dir = join(__dirname, '..');
  const files = (readdirSync(dir, { recursive: true }) as string[]).filter((f) => f.endsWith('.tsx') && !f.includes('.test.'));

  it('finds the frame callbacks', () => {
    const n = files.reduce((a, f) => a + frameBodies(readFileSync(join(dir, f), 'utf8')).length, 0);
    expect(n).toBeGreaterThanOrEqual(20);
  });

  it('none in a frame callback but the hovered card', () => {
    const bad: string[] = [];
    for (const f of files) {
      for (const body of frameBodies(readFileSync(join(dir, f), 'utf8'))) {
        for (const line of body.split(/\r?\n/)) {
          if (!READ.test(line) || /^\s*(\/\/|\*|\/\*)/.test(line) || ALLOWED.some((a) => a.test(line))) continue;
          bad.push(`${f}: ${line.trim()}`);
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it('none in what the signs do each frame, called from their callback', () => {
    const src = readFileSync(join(dir, 'signs', 'VolumeSigns.tsx'), 'utf8').replace(/\r/g, '');
    const at = src.indexOf('  function place(): void {');
    const body = src.slice(at, src.indexOf('\n  }\n', at));
    expect(body.length).toBeGreaterThan(500);
    expect(body.split('\n').filter((l) => READ.test(l))).toEqual([]);
  });
});
