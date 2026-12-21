import { describe, expect, it } from 'vitest';
import type { Dataset } from '../state/types';
import { CATALOG } from './catalog';
import { extent } from './kit';
import { GADGET_KINDS } from './gadgets';
import { carryOfWeapon, gadgetFigure, hiddenRow, loadoutColumns, operatorLabel, placedFigure, ROLE_FIGURES, tacticalColumns, tacticalFigure } from './tactical';
import { placedGadgets, drawPlacedGadgets } from './gadgetLayer';
import { InstanceBatches } from './instances';
import { FigureReplay } from './replay';

const cat = (name: string, labels: string[], ids: number[]) => ({ name, kind: 'category', data: Uint32Array.from(ids), min: 0, max: labels.length - 1, categories: labels });

/**
 * Six rows of a round: Ash's body (assault rifle, attack), her drone, a
 * gadget she placed twice written (once at the origin, before it is placed),
 * Mute's body (SMG, defence) and a mark; then the round ends.
 */
const dataset = {
  count: 7,
  time: new Float64Array([1, 1, 2, 3, 4, 5, 9]),
  px: new Float32Array([10, 12, 0, 14, 20, 30, 10]),
  py: new Float32Array([0, 0, -100, 0, 0, 1, 0]),
  pz: new Float32Array([5, 6, 0, 7, 8, 9, 5]),
  yaw: new Float32Array(7),
  personId: new Uint32Array([0, 1, 2, 2, 3, 4, 0]),
  personLabels: ['Ash', 'Ash · drone 1', 'Ash · gadget 1', 'Mute', ''],
  personTeam: new Uint8Array([0, 0, 0, 1, 1]),
  sessionId: new Uint32Array(7),
  attrs: [
    cat('pawn', ['operator', 'drone', 'gadget', 'mark'], [0, 1, 2, 2, 0, 3, 0]),
    cat('operator', ['Ash', 'Mute', ''], [0, 0, 0, 0, 1, 2, 0]),
    cat('operatorRole', ['entry', 'anti-gadget', ''], [0, 0, 0, 0, 1, 2, 0]),
    cat('primaryClass', ['assault rifle', 'smg', ''], [0, 0, 0, 0, 1, 2, 0]),
    cat('side', ['attack', 'defense', ''], [0, 0, 0, 0, 1, 2, 0]),
    cat('gadget', ['Breach Charge', 'Bulletproof Camera', ''], [0, 0, 0, 0, 1, 2, 0]),
    cat('gadgetRole', ['breach', 'intel', ''], [0, 0, 0, 0, 1, 2, 0]),
    { name: 'round', kind: 'number', data: new Float32Array([1, 1, 1, 1, 1, 1, 1]), min: 1, max: 1 },
  ],
} as unknown as Dataset;

describe('close-quarters figures', () => {
  it('builds every operator and gadget figure, people a person tall and gadgets their size', () => {
    for (const k of GADGET_KINDS) {
      const x = extent(CATALOG[k].build());
      expect(Math.max(x.length, x.width, x.height), k).toBeLessThan(2.8);
    }
    const x = extent(CATALOG['operator-shield-defense'].build());
    expect(x.height).toBeGreaterThan(1.6);
    expect(x.height).toBeLessThan(2.0);
    // A claymore's face is about 22 cm wide, a drone about 30 cm.
    // A hologram and a robot body stand a person tall; the wall of light is wider than a door.
    for (const k of ['hologram-decoy', 'robot-shell']) expect(extent(CATALOG[k].build()).height, k).toBeGreaterThan(1.6);
    expect(extent(CATALOG['light-wall-projector'].build()).width).toBeGreaterThan(2);
    const clay = extent(CATALOG.claymore.build());
    expect(clay.width).toBeGreaterThan(0.18);
    expect(clay.width).toBeLessThan(0.3);
  });

  it('names a gadget by its name, then by its role', () => {
    expect(gadgetFigure('Barbed Wire')).toBe('barbed-wire');
    expect(gadgetFigure('Black Mirror')).toBe('one-way-window');
    expect(gadgetFigure('"Rtila" Electroclaw')).toBe('jammer');
    expect(gadgetFigure('Exothermic Charge')).toBe('hard-breach-charge');
    // Accented names as Ubisoft writes them (they fell to the generic device).
    expect(gadgetFigure('K\u00f3na Station')).toBe('supply-box');
    expect(gadgetFigure('Volc\u00e1n Canister')).toBe('gas-canister');
    // The placed abilities that drew the generic device until round 47: each its own figure now.
    expect(gadgetFigure('Prisma')).toBe('decoy-projector');
    expect(gadgetFigure('Gemini Replicator')).toBe('hologram-decoy');
    expect(gadgetFigure('R.O.U. Projector System')).toBe('light-wall-projector');
    expect(gadgetFigure('Horus Lance Launcher')).toBe('lance-spike');
    expect(gadgetFigure('V10 Pantheon Shells')).toBe('robot-shell');
    expect(gadgetFigure('Observation Blocker')).toBe('view-blocker');
    expect(gadgetFigure('Something New', 'trap')).toBe('floor-trap');
    expect(gadgetFigure('', '')).toBeNull();
    for (const f of Object.values(ROLE_FIGURES)) expect(CATALOG[f], f).toBeDefined();
  });

  it('draws a body as its operator with its weapon and side, a drone as the drone, and nothing for gadgets and marks', () => {
    const c = tacticalColumns(dataset)!;
    expect(c).not.toBeNull();
    expect(tacticalFigure(c, 0)).toBe('op-ash-rifle-attack');
    expect(tacticalFigure(c, 4)).toBe('op-mute-smg-defense');
    expect(tacticalFigure(c, 1)).toBe('siege-drone');
    expect(hiddenRow(c, 3)).toBe(true);
    expect(hiddenRow(c, 5)).toBe(true);
    for (const r of [0, 1, 4]) expect(CATALOG[tacticalFigure(c, r)!]).toBeDefined();
    const fr = new FigureReplay();
    expect(fr.knowsTypes(dataset)).toBe(true);
    expect(fr.kindOf(dataset, 0)).toBe('op-ash-rifle-attack');
  });

  it("draws a drone by the reader's unit type where it names one, else by whose drone it is", () => {
    const d = {
      attrs: [
        cat('operator', ['Ash', 'Echo', 'Flores'], [0, 1, 2, 0]),
        cat('pawn', ['drone'], [0, 0, 0, 0]),
        cat('unitType', ['drone', 'shock-drone', 'rce-ratero', 'something-new'], [1, 0, 2, 3]),
      ],
    } as unknown as Parameters<typeof tacticalColumns>[0];
    const c = tacticalColumns(d)!;
    expect(tacticalFigure(c, 0)).toBe('shock-drone');
    expect(tacticalFigure(c, 1)).toBe('siege-drone');
    expect(tacticalFigure(c, 2)).toBe('ratero-drone');
    expect(tacticalFigure(c, 3)).toBe('siege-drone');
    for (const r of [0, 1, 2, 3]) expect(CATALOG[tacticalFigure(c, r)!]).toBeDefined();
  });

  it('keeps a placed gadget from where it was placed until its round ends', () => {
    const ix = placedGadgets(dataset)!;
    expect(ix.items.length).toBe(1);
    // The row at the origin is no place; the round's last row is at 9 s.
    expect(ix.items[0].times[0]).toBe(3);
    expect(ix.items[0].end).toBe(9);
    expect(ix.items[0].figure).toBe(placedFigure(tacticalColumns(dataset)!, 3));
    const count = (time: number) => drawPlacedGadgets(dataset, new InstanceBatches(), { time, session: -1, scale: 1, template: (k) => CATALOG[k]?.build() ?? null });
    expect(count(2.5)).toBe(0);
    expect(count(6)).toBe(1);
    expect(count(9.5)).toBe(0);
  });

  it('labels a soldier with the operator played then and their role symbol', () => {
    expect(operatorLabel(dataset, 0, 1.5)).toBe('Ash ➤');
    expect(operatorLabel(dataset, 3, 4)).toBe('Mute ↯');
  });
});

describe('soldiers by the gun they hold (user test 2026-12-12, T8: classes in the replay)', () => {
  /** Counter-Strike rows: a T with an AK, then a knife, then an AWP; a CT with an MP9; columns as the CS2 converter writes them. */
  const cs = {
    count: 4,
    time: new Float64Array([1, 2, 3, 1]),
    px: new Float32Array([1, 2, 3, 9]),
    py: new Float32Array(4),
    pz: new Float32Array([1, 1, 1, 9]),
    yaw: new Float32Array(4),
    personId: new Uint32Array([0, 0, 0, 1]),
    personLabels: ['t1', 'ct1'],
    personTeam: new Uint8Array([0, 1]),
    sessionId: new Uint32Array(4),
    attrs: [cat('weapon', ['AK-47', 'Knife', 'AWP', 'MP9', 'Smoke Grenade'], [0, 1, 2, 3]), cat('side', ['T', 'CT'], [0, 0, 0, 1])],
  } as unknown as Dataset;

  it('names guns by class, and nothing for what is no gun', () => {
    expect(carryOfWeapon('AK-47')).toBe('rifle');
    expect(carryOfWeapon('M4A1-S')).toBe('rifle');
    expect(carryOfWeapon('AWP')).toBe('dmr');
    expect(carryOfWeapon('SSG 08')).toBe('dmr');
    expect(carryOfWeapon('MP9')).toBe('smg');
    expect(carryOfWeapon('Nova')).toBe('shotgun');
    expect(carryOfWeapon('Negev')).toBe('lmg');
    expect(carryOfWeapon('Desert Eagle')).toBe('pistol');
    expect(carryOfWeapon('Knife')).toBeNull();
    expect(carryOfWeapon('Smoke Grenade')).toBeNull();
    expect(carryOfWeapon('C4 Explosive')).toBeNull();
  });

  it('draws each player as the soldier with their gun and side band, the last gun while they hold a knife', () => {
    expect(tacticalColumns(cs)).toBeNull();
    expect(loadoutColumns(cs)?.weapon.name).toBe('weapon');
    const fr = new FigureReplay();
    expect(fr.soldierKind(cs, 0)).toBe('operator-rifle-attack');
    expect(fr.soldierKind(cs, 1)).toBe('operator-rifle-attack');
    expect(fr.soldierKind(cs, 2)).toBe('operator-dmr-attack');
    expect(fr.soldierKind(cs, 3)).toBe('operator-smg-defense');
    for (const r of [0, 2, 3]) expect(CATALOG[fr.soldierKind(cs, r)]).toBeTruthy();
    // A table without gun names stays the plain soldier.
    expect(new FigureReplay().soldierKind({ ...cs, attrs: [cat('weapon', ['a', 'b'], [0, 1, 0, 1])] } as unknown as Dataset, 0)).toBe('soldier');
  });
});

describe('placed gadget rows that are no places', () => {
  it('passes over the origin, far below and denormal coordinates', async () => {
    const { placedAt } = await import('./gadgetLayer');
    const d = {
      px: Float32Array.from([-69, 0.001, -69, 8.6e-41, -63.9]),
      py: Float32Array.from([6.2, 0.5, -120, 0, 0.95]),
      pz: Float32Array.from([20.5, 0.002, 20.5, 0, 1e-41]),
    };
    expect([0, 1, 2, 3, 4].map((r) => placedAt(d, r))).toEqual([true, false, false, false, false]);
  });
});

describe('a placed gadget destroyed or picked up', () => {
  it('is gone from the row that says so, by its track named in the detail', () => {
    // Ash's body at 1-9 s, her barbed wire placed at 2 s, destroyed at 5 s (a use row at her body names it).
    const d = {
      count: 5,
      time: new Float64Array([1, 2, 3, 5, 9]),
      px: new Float32Array([10, 14, 14, 10, 10]),
      py: new Float32Array([0, 0, 0, 0, 0]),
      pz: new Float32Array([5, 7, 7, 5, 5]),
      yaw: new Float32Array(5),
      personId: new Uint32Array([0, 1, 1, 0, 0]),
      personLabels: ['Ash', 'Ash · gadget 1'],
      personTeam: new Uint8Array([0, 0]),
      sessionId: new Uint32Array(5),
      attrs: [
        cat('pawn', ['operator', 'gadget'], [0, 1, 1, 0, 0]),
        cat('operator', ['Ash'], [0, 0, 0, 0, 0]),
        cat('primaryClass', ['assault rifle'], [0, 0, 0, 0, 0]),
        cat('gadgetType', ['', 'Barbed Wire'], [0, 1, 1, 0, 0]),
        cat('event', ['position', 'gadget', 'gadget_destroyed'], [0, 1, 1, 2, 0]),
        cat('track', ['Ash', 'Ash gadget 1.1'], [0, 1, 1, 0, 0]),
        cat('detail', ['', '{"object": "Ash gadget 1.1"}'], [0, 0, 0, 1, 0]),
        { name: 'round', kind: 'number', data: new Float32Array([1, 1, 1, 1, 1]), min: 1, max: 1 },
      ],
    } as unknown as Dataset;
    const ix = placedGadgets(d)!;
    expect(ix.items.length).toBe(1);
    expect(ix.items[0].end).toBe(5);
    const count = (time: number) => drawPlacedGadgets(d, new InstanceBatches(), { time, session: -1, scale: 1, template: (k) => CATALOG[k]?.build() ?? null });
    expect(count(4)).toBe(1);
    expect(count(6)).toBe(0);
  });
});
