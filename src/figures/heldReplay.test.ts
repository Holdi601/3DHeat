import { afterAll, describe, expect, it, vi } from 'vitest';

// Whether a figure's own clips are here (`personClipsHere`): none are in a test, unless one says so.
const clips = vi.hoisted(() => ({ here: false }));
vi.mock('./clipSets', async (load) => ({ ...(await load<typeof import('./clipSets')>()), personClipsHere: () => clips.here }));
import { ALIASES, CATALOG } from './catalog';
import { installModelPackIndex, packItemFigure, removeFigurePack } from './figurepack';
import { splitHeld } from './heldName';
import { FigureReplay } from './replay';
import { EMPTY_HANDS, WEAPON } from './personRig';
import type { ModelPackIndex } from './modelpack';
import type { AttributeColumn, Dataset } from '../state/types';
import { CUBE_STRIDE } from '../data/tracks';

const points = {
  pelvis: [0, 0.95, 0],
  spine: [0, 1.15, 0],
  neck: [0, 1.5, 0],
  head: [0, 1.65, 0],
  hip_l: [0, 0.94, -0.1],
  knee_l: [0, 0.5, -0.1],
  ankle_l: [0, 0.08, -0.1],
  hip_r: [0, 0.94, 0.1],
  knee_r: [0, 0.5, 0.1],
  ankle_r: [0, 0.08, 0.1],
  shoulder_l: [0, 1.42, -0.22],
  elbow_l: [0, 1.42, -0.52],
  wrist_l: [0, 1.42, -0.8],
  shoulder_r: [0, 1.42, 0.22],
  elbow_r: [0, 1.42, 0.52],
  wrist_r: [0, 1.42, 0.8],
};

const index = {
  version: 1,
  packs: [
    {
      game: 'heldtest',
      units: {
        HeldTest_Officer: { tag: 'p', domain: 'person', kind: 'swat', type: 'swat officer', rig: { format: 1, armed: false, pose: 'apose', points } },
        HeldTest_Suspect: { tag: 's', domain: 'person', kind: 'suspect', type: 'suspect', rig: { format: 1, armed: false, pose: 'apose', points } },
        Primary_HT416: { tag: 'w', domain: 'item', kind: 'weapon', type: 'weapon', name: 'HT416' },
        Secondary_HTPistol: { tag: 'q', domain: 'item', kind: 'weapon', type: 'weapon', name: 'HTPistol' },
      },
    },
  ],
} as unknown as ModelPackIndex;

function dataset(): Dataset {
  // Person 0 (officer): HT416 at the ready, then holstered; person 1 (suspect): an item the pack has no model of.
  const rows = [
    { p: 0, fig: 'HeldTest_Officer', item: 'HT416', st: 'ready' },
    { p: 0, fig: 'HeldTest_Officer', item: 'HT416', st: 'holstered' },
    { p: 0, fig: 'HeldTest_Officer', item: 'None', st: '' },
    { p: 1, fig: 'HeldTest_Suspect', item: 'M32A1_Gas', st: 'ready' },
    { p: 0, fig: 'HeldTest_Officer', item: 'HTPistol', st: 'ready' },
  ];
  const cat = (name: string, values: string[]): AttributeColumn => {
    const labels = [...new Set(values)];
    return { name, kind: 'category', data: Uint32Array.from(values.map((v) => labels.indexOf(v))), min: 0, max: labels.length - 1, categories: labels } as AttributeColumn;
  };
  const n = rows.length;
  return {
    id: 'held',
    name: 'held',
    count: n,
    px: new Float32Array(n).fill(5),
    py: new Float32Array(n),
    pz: new Float32Array(n).fill(5),
    time: Float32Array.from(rows, (_, i) => i),
    personId: Uint32Array.from(rows, (r) => r.p),
    personLabels: ['a', 'b'],
    personShared: null,
    sessionId: null,
    lifetime: null,
    yaw: null,
    pitch: null,
    bounds: { minX: -100, minY: 0, minZ: -100, maxX: 100, maxY: 10, maxZ: 100 },
    timeRange: [0, n - 1],
    attrs: [cat('figure', rows.map((r) => r.fig)), cat('item', rows.map((r) => r.item)), cat('weaponState', rows.map((r) => r.st))],
  } as unknown as Dataset;
}

installModelPackIndex(CATALOG, index, undefined, ALIASES);
afterAll(() => removeFigurePack(CATALOG));

describe('people drawn with the item they hold', () => {
  it('draws a pack person as holding their item, the same figure for every row of theirs; one with no model as themselves', () => {
    const d = dataset();
    const fr = new FigureReplay();
    const officer = fr.kindOf(d, 0)!;
    expect(officer).toContain('@model:heldtest:heldtest_officer');
    const held = fr.heldKind(d, 0, officer);
    expect(splitHeld(held)).toEqual({ person: officer, item: 'item@model:heldtest:primary_ht416' });
    expect(CATALOG[held].domain).toBe('person');
    // One figure a person (the GPU draws a track with one): also at the rows they hold it holstered or hold nothing.
    for (const row of [1, 2]) expect(fr.heldKind(d, row, fr.kindOf(d, row)!)).toBe(held);
    // The M32A1: no model, never another weapon - the suspect as they are, and counted.
    const suspect = fr.kindOf(d, 3)!;
    expect(fr.heldKind(d, 3, suspect)).toBe(suspect);
    expect(fr.heldItems(d)!.missing.get('M32A1_Gas')).toBe(1);
    // The rows' arm codes: in the hands at the ready, put away holstered, empty hands where the row holds nothing.
    // The pistol is not the one they hold most: empty hands there for a figure with one item.
    expect(Array.from(fr.heldItems(d)!.codes)).toEqual([WEAPON.ready, WEAPON.holstered, EMPTY_HANDS, WEAPON.ready, WEAPON.ready + EMPTY_HANDS]);
    // Drawn with each row's own item: the hands empty only where the row holds none the pack has.
    expect(Array.from(fr.heldItems(d)!.rowCodes)).toEqual([WEAPON.ready, WEAPON.holstered, EMPTY_HANDS, WEAPON.ready, WEAPON.ready]);
  });

  it('draws a free-armed pack person with the item of each row beside them, not one item a match', () => {
    const d = dataset();
    const fr = new FigureReplay();
    const officer = fr.kindOf(d, 0)!;
    // Its model's figure, once here: joints of its own and free arms (the stand-in meanwhile is the catalogue's).
    const t = { rig: { armed: false } };
    const beside = (row: number, kind = officer) => (fr as unknown as { itemBeside(d: Dataset, r: number, k: string, t: unknown): string }).itemBeside(d, row, kind, t);
    // The row's own item (holstered too: the pose puts it away), none where the row holds nothing or no model is there.
    expect(beside(0)).toBe('item@model:heldtest:primary_ht416');
    expect(beside(1)).toBe('item@model:heldtest:primary_ht416');
    expect(beside(2)).toBe('');
    expect(beside(3, fr.kindOf(d, 3)!)).toBe('');
    // No knife or grenade among them: both hands.
    expect([0, 2, 4].map((r) => fr.heldItems(d)!.single(r))).toEqual([false, false, false]);
    // A figure that holds its item already draws none beside it.
    expect(beside(0, fr.heldKind(d, 0, officer))).toBe('');
  });

  it('builds an item from its own data, no catalogue figure: none before it is here, none for other names', () => {
    expect(CATALOG['item@model:heldtest:primary_ht416']).toBeUndefined();
    expect(packItemFigure('item@model:heldtest:primary_ht416')).toBeNull();
    expect(packItemFigure(fr0Officer())).toBeNull();
    expect(packItemFigure('item@model:heldtest:nothing')).toBeNull();
  });

  it("reads a row that names nobody as the person's row before: the figure, what they hold and how", () => {
    const d = dataset();
    // Person 0 is hit between their rows: the event's row leaves figure, item and weapon state empty.
    for (const a of d.attrs) {
      let none = a.categories!.indexOf('');
      if (none < 0) none = a.categories!.push('') - 1;
      (a.data as Uint32Array)[1] = none;
    }
    const fr = new FigureReplay();
    const own = fr.kindOf(d, 0)!;
    expect(fr.kindOf(d, 1)).toBeNull();
    expect(fr.heldItems(d)!.at(1)).toBe('item@model:heldtest:primary_ht416');
    const cubes = new Float32Array(2 * CUBE_STRIDE).fill(1);
    for (let i = 0; i < 40 && !fr.kindsDrawn[0]; i++) fr.build(d, cubes, 2, Int32Array.of(0, 1), { scale: 1, time: 1, unknown: 'box' });
    expect(fr.kindsDrawn[0]).toContain(own.split('+')[0]);
    expect(fr.kindsDrawn[1]).toBe(fr.kindsDrawn[0]);
    expect(fr.restCount).toBe(0);
  });

  it('keeps the body already drawn while the figure with another item is on its way, never a box', () => {
    const d = dataset();
    const fr = new FigureReplay();
    const officer = fr.kindOf(d, 0)!;
    const rifle = fr.heldKind(d, 0, officer);
    const pistol = rifle.replace('primary_ht416', 'secondary_htpistol');
    const here = new Set<string>();
    const inside = fr as unknown as { ready(k: string): boolean; templateSoon(k: string): null; readyKind(d: Dataset, r: number, own: string, k: string): string };
    const asked: string[] = [];
    inside.ready = (k) => here.has(k);
    inside.templateSoon = (k) => (asked.push(k), null);
    // Nothing here yet: the figure asked for (its stand-in).
    expect(inside.readyKind(d, 0, officer, rifle)).toBe(rifle);
    here.add(officer);
    expect(inside.readyKind(d, 4, officer, pistol)).toBe(officer);
    expect(asked).toContain(pistol);
    here.add(rifle);
    expect(inside.readyKind(d, 0, officer, rifle)).toBe(rifle);
    expect(inside.readyKind(d, 4, officer, pistol)).toBe(rifle);
    here.add(pistol);
    expect(inside.readyKind(d, 4, officer, pistol)).toBe(pistol);
    // Another body (an operator of the next round) is never lent.
    expect(inside.readyKind(d, 4, 'other', 'other2')).toBe('other2');
  });

  it("draws a person moved by their game's own clips with each row's own item once its clips are here, the one held most meanwhile", () => {
    const d = dataset();
    const fr = new FigureReplay();
    const officer = fr.kindOf(d, 0)!;
    const most = fr.heldKind(d, 0, officer);
    clips.here = false;
    // Not here yet: the figure with the rifle stands in at the pistol row and at the empty one.
    for (const row of [0, 2, 4]) expect(fr.heldKindAt(d, row, officer)).toBe(most);
    clips.here = true;
    try {
      expect(fr.heldKindAt(d, 0, officer)).toBe(most);
      expect(fr.heldKindAt(d, 1, officer)).toBe(most);
      expect(splitHeld(fr.heldKindAt(d, 4, officer))).toEqual({ person: officer, item: 'item@model:heldtest:secondary_htpistol' });
      // Nothing in the hands: the person alone.
      expect(fr.heldKindAt(d, 2, officer)).toBe(officer);
      // One whose item the pack has no model of: themselves, never another weapon.
      expect(fr.heldKindAt(d, 3, fr.kindOf(d, 3)!)).toBe(fr.kindOf(d, 3));
    } finally {
      clips.here = false;
    }
  });
});

function fr0Officer(): string {
  return new FigureReplay().kindOf(dataset(), 0)!;
}
