import { describe, expect, it } from 'vitest';
import type { HostMemory } from '../data/hostMemory';
import type { SkinRef } from '../figures/skinLayout';
import { appSkinRoom, FIGURE_SKIN_BUDGET, LAST_STEP, shareSkins, skinStepBytes, stepFor, type SkinAsker } from './skinRoom';

const GB = 1024 ** 3;
const MB = 1e6;
/** The largest atlas there is, with its surface atlas: 28 MB. */
const atlas: Pick<SkinRef, 'w' | 'h' | 'surface'> = { w: 2048, h: 2048, surface: true };
const TYPES = 60;

/** Sixty types, the first the longest on screen. */
const types = (packed: boolean, now: number | null = null): SkinAsker[] =>
  Array.from({ length: TYPES }, (_, i) => ({ key: `t${String(i).padStart(2, '0')}`, bytes: Array.from({ length: LAST_STEP + 1 }, (_, s) => skinStepBytes(atlas, packed, s)), side: 2048, px: 1200 / (i + 1), now }));
const total = (a: SkinAsker[], steps: Map<string, number>) => a.reduce((n, t) => n + t.bytes[steps.get(t.key)!], 0);

/** A card read by the system: others hold 1 GB of it, this app `own` besides its atlases (`atlases`). */
const card = (gb: number, own: number, atlases = 0): HostMemory => ({ totalBytes: 64 * GB, freeBytes: 32 * GB, cpus: 16, platform: 'win32', vramBytes: gb * GB, vramSource: 't', vramBudgetBytes: gb * GB * 0.95, vramUsedBytes: GB + own + atlases, vramOwnBytes: own + atlases });
const held = (gpuRows: number, gpuOther: number) => ({ gpuRows, gpuOther, ram: 0 });

describe('the room for models\' textures in the app', () => {
  it('sixty types of 28 MB: all at full size on 24, 8 and 4 GB', () => {
    expect(skinStepBytes(atlas, false) / MB).toBeCloseTo(28, 0);
    for (const [gb, own] of [[24, 6 * GB], [8, 3 * GB], [4, 1.2 * GB]] as const) {
      const room = appSkinRoom(card(gb, own), held(own / 2, own / 4), 0)!;
      const all = types(true);
      const steps = shareSkins(all, room);
      expect([...steps.values()].every((s) => s === 0), `${gb} GB`).toBe(true);
      expect(total(all, steps)).toBeLessThanOrEqual(room);
      // Far past the cap of 256 MB that the app had.
      expect(total(all, steps)).toBeGreaterThan(FIGURE_SKIN_BUDGET);
    }
  });

  it('uncompressed too on 24 and 8 GB; on 4 GB the smaller ones on screen get smaller, none goes without', () => {
    const at = (gb: number, own: number) => {
      const room = appSkinRoom(card(gb, own), held(0, 0), 0)!;
      const all = types(false);
      const steps = shareSkins(all, room);
      expect(total(all, steps)).toBeLessThanOrEqual(room);
      return all.map((t) => steps.get(t.key)!);
    };
    expect(at(24, 6 * GB).every((s) => s === 0)).toBe(true);
    expect(at(8, 3 * GB).every((s) => s === 0)).toBe(true);
    const small = at(4, 1.2 * GB);
    expect(small).toHaveLength(TYPES);
    expect(small[0]).toBe(0);
    expect(small.some((s) => s > 0)).toBe(true);
    // Never sharper further down the list than at its head.
    expect(Math.max(...small.slice(0, 10))).toBeLessThanOrEqual(Math.min(...small.slice(-10)));
  });

  it('leaves the reserve free, and a full card still shows every type', () => {
    for (const gb of [4, 8, 24]) {
      const own = gb * GB * 0.4;
      const room = appSkinRoom(card(gb, own), held(0, 0), 0)!;
      // Others, this app and all the atlases it may have: a gigabyte of the card, or a twentieth, stays free.
      expect(GB + own + room).toBeLessThanOrEqual(gb * GB - Math.max(GB, gb * GB * 0.05) + 1);
    }
    const none = appSkinRoom(card(4, 3 * GB), held(0, 0), 0)!;
    expect(none).toBe(0);
    const steps = shareSkins(types(true), none);
    expect([...steps.values()].every((s) => s === LAST_STEP)).toBe(true);
    // Sixty of the smallest: about 6 MB.
    expect(total(types(true), steps) / MB).toBeLessThan(10);
  });

  it('does not count the atlases against themselves', () => {
    const empty = appSkinRoom(card(8, 2 * GB, 0), held(0, 0), 0)!;
    const full = appSkinRoom(card(8, 2 * GB, 400 * MB), held(0, 400 * MB), 400 * MB)!;
    expect(full).toBeCloseTo(empty, -1);
  });

  it('falls with the level and the heat, by the system\'s count or, without one, by the viewer\'s own', () => {
    expect(appSkinRoom(card(24, 2 * GB), held(0, 0), 0)! - appSkinRoom(card(24, 9 * GB), held(0, 0), 0)!).toBeCloseTo(7 * GB, -2);
    const unread = { ...card(24, 0), vramUsedBytes: null, vramOwnBytes: null };
    expect(appSkinRoom(unread, held(0, 0), 0)! - appSkinRoom(unread, held(4 * GB, 3 * GB), 0)!).toBeCloseTo(7 * GB, -2);
    expect(appSkinRoom({ ...unread, vramBytes: null }, held(0, 0), 0)).toBeNull();
    expect(appSkinRoom(null, held(0, 0), 0)).toBeNull();
  });
});

describe('who gets the room', () => {
  it('a browser\'s cap: the largest on screen sharpest, all of them there', () => {
    const all = types(true);
    const steps = shareSkins(all, FIGURE_SKIN_BUDGET);
    expect(total(all, steps)).toBeLessThanOrEqual(FIGURE_SKIN_BUDGET);
    expect(steps.get('t00')).toBe(0);
    expect(steps.size).toBe(TYPES);
  });

  it('gives a figure the size its length on screen needs before any gets more', () => {
    expect([stepFor(2048, 600), stepFor(2048, 200), stepFor(2048, 100), stepFor(2048, 10)]).toEqual([0, 1, 2, 3]);
    const b = types(true)[0].bytes;
    const two: SkinAsker[] = [{ key: 'far', bytes: b, side: 2048, px: 20, now: null }, { key: 'near', bytes: b, side: 2048, px: 900, now: null }];
    const steps = shareSkins(two, (b[0] + b[1]) / 0.9 + 1);
    expect([steps.get('near'), steps.get('far')]).toEqual([0, 1]);
  });

  it('changes nothing for a few megabytes, nor when two of a size swap places', () => {
    const first = shareSkins(types(true), 200 * MB);
    const now = types(true).map((t) => ({ ...t, now: first.get(t.key)! }));
    for (const room of [185, 196, 200]) expect([...shareSkins(now, room * MB)]).toEqual([...first]);
    // A little more room: some get finer, none coarser, so nothing goes back and forth.
    const more = shareSkins(now, 204 * MB);
    for (const [k, s] of more) expect(s).toBeLessThanOrEqual(first.get(k)!);
    const b = now[0].bytes;
    const pair = (a: number, c: number): SkinAsker[] => [{ key: 'a', bytes: b, side: 2048, px: a, now: 0 }, { key: 'c', bytes: b, side: 2048, px: c, now: LAST_STEP }];
    const room = (b[0] + b[LAST_STEP]) / 0.9 + 1;
    expect(shareSkins(pair(500, 550), room).get('a')).toBe(0);
    expect(shareSkins(pair(500, 900), room).get('a')).toBeGreaterThan(0);
  });
});
