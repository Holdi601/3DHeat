import { beforeEach, describe, expect, it } from 'vitest';
import type { FilterDef } from './model';
import { useDash } from './store';

const st = () => useDash.getState();
const value = (field = 'weapon'): FilterDef => ({ id: 'v', field, op: 'in', values: ['Rifle'] });
const kept = (dash: string) => [...(st().dashboards.find((d) => d.id === dash)!.filters ?? []), ...st().pages.filter((p) => p.dashId === dash).flatMap((p) => p.filters ?? [])].length;

describe("a slicer's value goes with the slicer", () => {
  let dash = '';
  let first = '';
  let slicer = '';
  beforeEach(() => {
    dash = st().create('made up');
    first = st().pages.find((p) => p.dashId === dash)!.id;
    slicer = st().addTile(first, 'slicer', { x: 0, y: 0 }, { axis: ['weapon'], opts: { allPages: true } }).id;
    st().setSlicer(slicer, value());
    expect(kept(dash)).toBe(1);
  });

  it('when its page is deleted: the other pages were narrowed by it for good, and its chip could not be taken off', () => {
    st().addPage(dash);
    st().removePage(first);
    expect(kept(dash)).toBe(0);
    st().undoEdit(dash);
    expect(kept(dash)).toBe(1);
  });

  it('one left behind by an earlier version is taken off by its chip', () => {
    useDash.setState({ tiles: st().tiles.filter((t) => t.id !== slicer) });
    st().setSlicer(slicer, null);
    expect(kept(dash)).toBe(0);
  });

  it('to its own page when it no longer counts for all, and back', () => {
    const on = () => [st().dashboards.find((d) => d.id === dash)!.filters?.length ?? 0, st().pages.find((p) => p.id === first)!.filters?.length ?? 0];
    expect(on()).toEqual([1, 0]);
    st().patchTile(slicer, { opts: { allPages: false } });
    expect(on()).toEqual([0, 1]);
    st().patchTile(slicer, { opts: { allPages: true } });
    expect(on()).toEqual([1, 0]);
    st().patchTile(slicer, { title: 'Weapons' });
    expect(on()).toEqual([1, 0]);
  });

  it('when it is given another field', () => {
    st().patchTile(slicer, { axis: ['map'] });
    expect(kept(dash)).toBe(0);
  });
});
