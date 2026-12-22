import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { clearMeshHolders, figureBudgetBytes, FIGURE_MIN, gpuFigureRoom, MeshLru, noteDrawn, noteFrameTime, registerMeshHolder, registerTemplateHolder, templateEvicted } from './meshBudget';
import type { FigureMesh } from './instances';
import { TemplateCache, type Template } from './kit';

let ids = 1;
const mesh = (bytes = 1000): FigureMesh => ({ id: ids++, data: new Float32Array(bytes / 4), count: 3 });

function lru(budget: number, o: { perStep?: number; held?: (m: FigureMesh) => boolean; lookPerStep?: number } = {}) {
  const clock = { t: 100_000 };
  const l = new MeshLru('test', () => budget, { idleMs: 5000, now: () => clock.t, held: o.held ?? (() => false), perStep: o.perStep, lookPerStep: o.lookPerStep });
  // No idle callbacks in a test: steps are taken by hand.
  l.schedule = () => {};
  return { l, clock };
}

afterEach(() => clearMeshHolders());

describe('figure mesh budget (FB12-R stability)', () => {
  it('lets go of the least recently used until within the budget', () => {
    const { l, clock } = lru(3000, { perStep: 10 });
    const dropped: string[] = [];
    for (const k of ['a', 'b', 'c', 'd', 'e']) {
      l.add(k, 1000, [mesh()], () => dropped.push(k));
      clock.t += 10;
    }
    // b used again: the oldest is now a, then c.
    l.touch('b');
    clock.t += 60_000;
    l.step();
    expect(l.bytes).toBeLessThanOrEqual(3000);
    expect(dropped).toEqual(['a', 'c']);
    expect(l.has('b')).toBe(true);
  });

  it('never lets go of one used or drawn in the last few seconds', () => {
    const { l, clock } = lru(1000, { perStep: 10 });
    const drawnMesh = mesh();
    const dropped: string[] = [];
    l.add('old-drawn', 1000, [drawnMesh], () => dropped.push('old-drawn'));
    l.add('old', 1000, [mesh()], () => dropped.push('old'));
    clock.t += 60_000;
    l.add('new', 1000, [mesh()], () => dropped.push('new'));
    // Drawn this frame (the renderer's stamp), though asked for a minute ago.
    noteFrameTime(clock.t - 100);
    noteDrawn(drawnMesh);
    l.step();
    expect(dropped).toEqual(['old']);
    // Over the budget still, but all of it in use: nothing more goes.
    expect(l.step()).toBe(0);
    expect(l.bytes).toBe(2000);
  });

  it('keeps what a live holder draws from', () => {
    const kept = mesh();
    const holder = { holdsMesh: (m: FigureMesh) => m === kept };
    registerMeshHolder(holder);
    const clock = { t: 100_000 };
    const l = new MeshLru('held', () => 0, { idleMs: 5000, now: () => clock.t, perStep: 10 });
    l.schedule = () => {};
    const dropped: string[] = [];
    l.add('held', 500, [kept], () => dropped.push('held'));
    l.add('free', 500, [mesh()], () => dropped.push('free'));
    clock.t += 60_000;
    l.step();
    expect(dropped).toEqual(['free']);
    expect(l.has('held')).toBe(true);
  });

  it('lets go of a few per step only (no hitch), the rest in later steps', () => {
    const { l, clock } = lru(0, { perStep: 3 });
    for (let i = 0; i < 10; i++) l.add(`k${i}`, 100, [mesh(100)], () => {});
    clock.t += 60_000;
    expect(l.step()).toBe(3);
    expect(l.size).toBe(7);
    expect(l.step()).toBe(3);
    expect(l.step()).toBe(3);
    expect(l.step()).toBe(1);
    expect(l.size).toBe(0);
    expect(l.evicted).toBe(10);
  });

  it('looks at a bounded number of entries per step', () => {
    const { l, clock } = lru(0, { perStep: 100, lookPerStep: 5 });
    const ms = Array.from({ length: 20 }, () => mesh(100));
    ms.forEach((m, i) => l.add(`k${i}`, 100, [m], () => {}));
    clock.t += 60_000;
    // The 5 oldest drawn this frame: the step looks at those five only and lets go of none.
    noteFrameTime(clock.t);
    for (let i = 0; i < 5; i++) noteDrawn(ms[i]);
    expect(l.step()).toBe(0);
    expect(l.size).toBe(20);
  });

  it('a re-asked entry comes back: added again after eviction it is kept', () => {
    const { l, clock } = lru(1500, { perStep: 10 });
    const cache = new Map<string, number>();
    const ask = (k: string) => {
      if (cache.has(k)) {
        l.touch(k);
        return cache.get(k);
      }
      cache.set(k, 1);
      l.add(k, 1000, [mesh()], () => cache.delete(k));
      return undefined;
    };
    ask('a');
    clock.t += 60_000;
    ask('b');
    l.step();
    expect(cache.has('a')).toBe(false);
    clock.t += 60_000;
    // Asked again: built anew and kept (b is the oldest now and goes).
    expect(ask('a')).toBeUndefined();
    l.step();
    expect(cache.has('a')).toBe(true);
    expect(cache.has('b')).toBe(false);
    expect(l.bytes).toBe(1000);
  });

  it('replacing an entry counts its bytes once', () => {
    const { l } = lru(10_000);
    l.add('a', 1000, [mesh()], () => {});
    l.add('a', 400, [mesh()], () => {});
    l.remove('nothing');
    expect(l.bytes).toBe(400);
    l.remove('a');
    expect(l.bytes).toBe(0);
  });

  it('a template let go is forgotten by the template caches that kept it', () => {
    const t = { min: [0, 0, 0], max: [1, 1, 1] } as unknown as Template;
    const other = { min: [0, 0, 0], max: [1, 1, 1] } as unknown as Template;
    const cache = new TemplateCache();
    cache.set('tank', t);
    cache.set('tank-variant', t);
    cache.set('jeep', other);
    const holder = { dropped: [] as string[], dropTemplate(x: Template) {
      this.dropped.push(...cache.dropValue(x));
    } };
    registerTemplateHolder(holder);
    templateEvicted(t);
    expect(holder.dropped.sort()).toEqual(['tank', 'tank-variant']);
    expect(cache.size).toBe(1);
  });

  it('sizes the budget from the machine, finest builds a third', () => {
    const b8 = figureBudgetBytes(8e9, null);
    expect(b8.models + b8.fine).toBe(2e9);
    expect(b8.fine).toBeLessThan(b8.models);
    const b2 = figureBudgetBytes(2e9, null);
    expect(b2.models + b2.fine).toBe(512e6);
    expect(figureBudgetBytes(8e9, 300e6).models + figureBudgetBytes(8e9, 300e6).fine).toBe(300e6);
  });

  // FB12-D1: the app is bound by its hardware only: a quarter of what is free, no ceiling; a browser stays at
  // 2 GB whatever the machine.
  it('lets the app use the machine, a browser at most 2 GB', () => {
    const sum = (b: { models: number; fine: number }) => b.models + b.fine;
    expect(sum(figureBudgetBytes(64e9, null, true, 40e9))).toBe(10e9);
    expect(sum(figureBudgetBytes(512e9, null, true, 400e9))).toBe(100e9);
    expect(sum(figureBudgetBytes(16e9, null, true, 1e9))).toBe(FIGURE_MIN);
    // Before the first reading of the machine: a quarter of what it says it has.
    expect(sum(figureBudgetBytes(64e9, null, true, null))).toBe(16e9);
    expect(sum(figureBudgetBytes(64e9, null, false, 40e9))).toBe(2e9);
  });

  it('has no fixed ceiling in the app (only the hardware)', () => {
    const src = readFileSync(join(__dirname, 'meshBudget.ts'), 'utf8');
    expect(src).not.toMatch(/FIGURE_APP_MAX/);
  });

  it('the shapes\' room on the card follows the card in the app, by the one account, not a quarter of it', () => {
    const GB = 1024 ** 3;
    // A 24 GB card, others hold 1 GB, this app 6 GB (rows 3, level 1, shapes 2).
    const host = { totalBytes: 64 * GB, freeBytes: 32 * GB, cpus: 16, platform: 'win32', vramBytes: 24 * GB, vramSource: 't', vramBudgetBytes: 22.8 * GB, vramUsedBytes: 7 * GB, vramOwnBytes: 6 * GB };
    const held = { gpuRows: 3 * GB, gpuOther: 3 * GB, ram: 0 };
    const app = gpuFigureRoom(host, true, held, 2 * GB);
    // What the card gives less headroom and what else of ours is there: far past a quarter (6 GB).
    expect(app).toBeGreaterThan(24 * GB / 4);
    // The shapes held are theirs: holding more of them does not take their room.
    expect(gpuFigureRoom({ ...host, vramUsedBytes: 8 * GB, vramOwnBytes: 7 * GB }, true, { ...held, gpuOther: 4 * GB }, 3 * GB)).toBeCloseTo(app, -6);
    // Others taking the card leave less, never under the least.
    const less = gpuFigureRoom({ ...host, vramUsedBytes: 23 * GB }, true, held, 2 * GB);
    expect(less).toBeLessThan(app - 15 * GB);
    expect(less).toBeGreaterThanOrEqual(FIGURE_MIN);
    // A browser: a quarter, as before.
    expect(gpuFigureRoom(host, false, held, 2 * GB)).toBe(24 * GB / 4);
  });
});
