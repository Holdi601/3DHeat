import { describe, expect, it } from 'vitest';
import type { AttributeColumn } from '../state/types';
import { beamMesh, beamOn, beamWords, CONE_M, LINE_M, type HeldLight } from './gunBeams';
import { heldItems } from './heldItems';
import { itemPieces, itemWithParts, splitHeld, heldName } from './heldName';
import { MESH_STRIDE } from './instances';
import { buildMeshFigure, type MeshFigureData } from './meshfig';
import { SEE_THROUGH_BELOW } from '../render/figureShaders';
import { attachmentFit, placeOf, weaponFit } from './weaponFit';
import { withParts } from './weaponParts';

const LO = [-1, -1, -1];
const HI = [1, 1, 1];

/** One tetrahedron a part, about `at`, a hand wide. */
function lod(parts: number[][]): string {
  const head = [parts.length];
  const body: number[] = [];
  for (const [x, y, z] of parts) {
    const p = [x, y, z, x + 0.1, y, z, x, y + 0.1, z, x, y, z + 0.1];
    head.push(4, 4);
    body.push(...p.map((v, i) => Math.round(((v - LO[i % 3]) / (HI[i % 3] - LO[i % 3])) * 65535)), 0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3);
  }
  return Buffer.from(new Uint16Array([...head, ...body]).buffer).toString('base64');
}
const at = (x: number, y: number, z: number) => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z];
const model = (parts: number[][], tags: string[], more: Partial<MeshFigureData>): MeshFigureData => ({
  anchor: 'centre', box: [...LO, ...HI], lods: [lod(parts)], parts: parts.map((_, i) => ({ name: i ? `p${i}` : 'hull', pivot: [0, 0, 0], ...(tags[i] ? { tag: tags[i] } : {}) })), ...more,
} as MeshFigureData);

const GUN = model([[0, 0, 0], [0.2, 0.2, 0]], ['', 'iron'], { weapon: weaponFit({ cls: 'Gun_A', sockets: { Sight: at(0.1, 0.3, 0), Rail: at(0.5, 0, 0) } }) });
const SCOPE = model([[0, 0, 0]], [], { attachment: attachmentFit({ attachment: { slot: 'scope', socket: 'Sight', hides: 'Iron', mods: { Gun_A: [0.05, 0, 0] }, lights: [] } }) });
/** Its vertices, those in the side's colour first. */
const all = (t: { team: Float32Array; fixed: Float32Array }) => [...t.team, ...t.fixed];

describe('a weapon with attachments', () => {
  it('has the scope on its socket, shifted as this weapon has it, and not the iron sight under it', () => {
    const bare = buildMeshFigure(GUN);
    const t = withParts(GUN, [{ data: SCOPE, look: { at: () => null, mean: [0.2, 0.3, 0.4] } }]);
    const v = all(t);
    expect(v.length).toBe(all(bare).length);
    // The iron sight stood at y 0.2 to 0.3, the scope's lowest is 0.3; its x 0.1 of the socket and 0.05 of the shift.
    const ys = Array.from({ length: v.length / 7 }, (_, i) => v[i * 7 + 1]);
    expect(ys.filter((y) => y > 0.15 && y < 0.29)).toEqual([]);
    const top = ys.map((_, i) => v[i * 7]).filter((_, i) => ys[i] > 0.29);
    expect(Math.min(...top)).toBeCloseTo(0.15, 3);
    const o = ys.findIndex((y) => y > 0.29) * 7;
    expect(v.slice(o + 3, o + 6).map((x) => Math.round(x * 100) / 100)).toEqual([0.2, 0.3, 0.4]);
    // The hands hold the bare weapon: its size stays.
    expect([t.min, t.max]).toEqual([buildMeshFigure({ ...GUN, hidden: ['iron'] }).min, buildMeshFigure({ ...GUN, hidden: ['iron'] }).max]);
  });

  it('leaves off what the weapon has no socket for, and hides nothing for it', () => {
    const odd = { ...SCOPE, attachment: { ...SCOPE.attachment!, socket: 'elsewhere' } };
    expect(all(withParts(GUN, [{ data: odd }])).length).toBe(all(buildMeshFigure(GUN)).length);
    expect(placeOf(GUN.weapon!, odd.attachment)).toBeNull();
  });

  it('reads only what is whole in a file', () => {
    expect(weaponFit({ cls: 'x', sockets: { a: [1, 2] } })).toBeUndefined();
    expect(weaponFit({})).toBeUndefined();
    expect(attachmentFit({})).toBeUndefined();
    expect(attachmentFit({ attachment: { slot: 'scope', socket: 'A', lights: [{ kind: 'light', at: [1], colour: [1, 1, 1] }, { kind: 'beam', at: [0, 0, 0], colour: [1, 1, 1] }] } })!.lights).toEqual([]);
  });
});

describe('names of fitted weapons', () => {
  it('name the weapon and its parts, also in a person\'s hands', () => {
    const n = itemWithParts('item@model:game:gun', ['Scope_A', 'Lamp_B']);
    expect(itemPieces(n)).toEqual(['item@model:game:gun', 'item@model:game:scope_a', 'item@model:game:lamp_b']);
    expect(itemPieces('item@model:game:gun')).toEqual(['item@model:game:gun']);
    expect(splitHeld(heldName('soldier@model:game:man', n))).toEqual({ person: 'soldier@model:game:man', item: n });
  });

  it('are one figure for each set of attachments a table names; an empty cell is the weapon as built', () => {
    const cat = (name: string, cells: string[]): AttributeColumn => {
      const categories = [...new Set(cells)];
      return { name, kind: 'category', data: Uint32Array.from(cells, (c) => categories.indexOf(c)), categories, min: 0, max: categories.length - 1 } as unknown as AttributeColumn;
    };
    const d = { attrs: [cat('item', ['Gun', 'Gun', 'Gun', 'Gun']), cat('attachments', ['', 'Scope_A||Grip_C', '||', 'Scope_A||Grip_C'])], personId: Uint32Array.of(0, 0, 0, 1), persons: 2 };
    const h = heldItems(d, [{ id: 'gun', names: ['Gun'], model: 'item@model:g:gun' }], (m, parts) => itemWithParts(m, parts))!;
    expect([0, 1, 2, 3].map(h.at)).toEqual(['item@model:g:gun', 'item@model:g:gun#scope_a,grip_c', 'item@model:g:gun', 'item@model:g:gun#scope_a,grip_c']);
  });
});

describe('a weapon\'s light and laser', () => {
  const light = (kind: HeldLight['kind'], cone = 12): HeldLight => ({ kind, at: at(0.5, 0, 0), cone, colour: [1, 0.9, 0.8], joint: 1, joints: 3 });

  it('are drawn from the lamp forward, see-through all along, and bound to the joint that holds the weapon', () => {
    for (const [l, reach] of [[light('light'), CONE_M], [light('laser'), LINE_M]] as const) {
      const m = beamMesh(l);
      expect(m.count % 3).toBe(0);
      expect(m.data.length).toBe(m.count * MESH_STRIDE);
      const x = Array.from({ length: m.count }, (_, i) => m.data[i * MESH_STRIDE]);
      expect(Math.min(...x)).toBeCloseTo(0.5, 5);
      expect(Math.max(...x)).toBeCloseTo(0.5 + reach, 4);
      for (let i = 0; i < m.count; i++) {
        expect(m.data[i * MESH_STRIDE + 6]).toBeLessThan(SEE_THROUGH_BELOW);
        expect(m.data[i * MESH_STRIDE + 13]).toBe(1);
        expect(m.data[i * MESH_STRIDE + 15]).toBe(3);
      }
      expect(beamMesh(l)).toBe(m);
    }
  });

  it('are on at the times the table says: a laser of 2 is the infrared one', () => {
    expect([beamOn(light('light'), 1, 0), beamOn(light('light'), 0, 1)]).toEqual([true, false]);
    expect([0, 1, 2].map((v) => [beamOn(light('laser'), 0, v), beamOn(light('ir'), 0, v)])).toEqual([[false, false], [true, false], [false, true]]);
  });

  it('stay as their person\'s row before where a row does not say', () => {
    const num = { name: 'weaponLight', kind: 'number', data: Float32Array.of(1, 0, NaN, NaN, 0), min: 0, max: 1 } as unknown as AttributeColumn;
    expect(Array.from(beamWords(num, 5, Uint32Array.of(0, 1, 0, 1, 0), 2)!)).toEqual([1, 0, 1, 0, 0]);
    const words = { name: 'weaponLaser', kind: 'category', data: Uint32Array.of(1, 0, 2), categories: ['', 'on', '2'], min: 0, max: 2 } as unknown as AttributeColumn;
    expect(Array.from(beamWords(words, 3, null, 1)!)).toEqual([1, 1, 2]);
    expect(beamWords({ ...num, data: Float32Array.of(0, NaN) } as AttributeColumn, 2, null, 1)).toBeNull();
    expect(beamWords(undefined, 2, null, 1)).toBeNull();
  });
});
