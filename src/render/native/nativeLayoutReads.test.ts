import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { watchRect } from './nativeRenderer';

/**
 * The app's packet for each frame takes the canvas's place from `watchRect` (a ResizeObserver over the canvas and the
 * elements it lies in): `getBoundingClientRect` in the frame made the browser lay the whole page out whenever React
 * had just changed it, 84 ms of one frame as a big level came into the app.
 */
describe('the canvas place in the app packet', () => {
  const src = readFileSync(join(__dirname, 'nativeRenderer.ts'), 'utf8') + readFileSync(join(__dirname, 'watchRect.ts'), 'utf8');

  it('read in the frame only until first known', () => {
    const reads = src.split(/\r?\n/).filter((l) => /getBoundingClientRect|clientWidth|clientHeight|offsetWidth|offsetHeight/.test(l) && !/^\s*(\/\/|\*)/.test(l));
    expect(reads.map((l) => l.trim())).toEqual(['const r = (this.canvasRect ??= this.canvas.getBoundingClientRect());', 'const r = el.getBoundingClientRect();']);
  });

  it('watchRect reads in the observer and on a window resize, and stops', () => {
    const observed: Element[] = [];
    let fire: (() => void) | null = null;
    const disconnect = vi.fn();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          fire = cb;
        }
        observe(e: Element) {
          observed.push(e);
        }
        disconnect = disconnect;
      },
    );
    const listeners = new Map<string, () => void>();
    vi.stubGlobal('window', { addEventListener: (k: string, f: () => void) => listeners.set(k, f), removeEventListener: (k: string) => listeners.delete(k) });
    let n = 0;
    const parent = { parentElement: null } as unknown as Element;
    const el = { parentElement: parent, getBoundingClientRect: () => ({ left: 10 + n++, top: 20, width: 300 }) } as unknown as Element;
    const got: { left: number }[] = [];
    const stop = watchRect(el, (r) => got.push(r));
    expect(observed).toEqual([el, parent]);
    fire!();
    listeners.get('resize')!();
    expect(got.map((r) => r.left)).toEqual([10, 11]);
    stop();
    expect(disconnect).toHaveBeenCalled();
    expect(listeners.size).toBe(0);
    vi.unstubAllGlobals();
  });
});

/**
 * The label layer's packet section places the labels against the canvas: that place comes from `watchRect` too, not
 * from a `getBoundingClientRect` in each frame (about 0.5 ms a frame of forced layout with 2,000 figures' labels).
 */
describe('the canvas place in the label layer', () => {
  it('read in the frame only until first known', () => {
    const src = readFileSync(join(__dirname, 'labels', 'layer.ts'), 'utf8');
    const reads = src.split(/\r?\n/).filter((l) => /canvas\.getBoundingClientRect/.test(l) && !/^\s*(\/\/|\*)/.test(l));
    expect(reads.map((l) => l.trim())).toEqual(['return (this.canvasRect ??= e.canvas.getBoundingClientRect());']);
    expect(src).toMatch(/this\.rectWatch = watchRect\(engine\.canvas,/);
  });
});
