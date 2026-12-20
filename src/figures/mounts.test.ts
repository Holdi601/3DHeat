import { describe, expect, it } from 'vitest';
import type { AttributeColumn, Dataset } from '../state/types';
import type { Joint, Template } from './kit';
import { expand, InstanceBatches, meshOf, MESH_STRIDE, NO_PITCH } from './instances';
import { addTurretParts, FLASH_SECONDS, gunKey, mountKeys, mountsOf, NO_MOUNT, partOfJoints, SECONDARY_GUN, turretParts } from './mounts';
import { aimOf } from './aim';
import { VertexBuffer, type Frame3 } from '../race/geometry';
import { HitMarkLayer, indexByUnit, lookOf, type HitMarks, type MarkPose, type MarkView } from './hitmarks';

/**
 * A ship's turrets turn each by its own rows (user 2026-12-20: "die Schiffstürme drehen sich komplett gar nicht"):
 * World of Warships' `turret` rows per gun, radians from each turret's rest (an after turret rests facing aft),
 * interpolated per gun, never mixed into one stream. All synthetic.
 */

/** One triangle a part: its first vertex where the test reads it (a muzzle 2 m out along the way it was built). */
function tri(out: number[], at: [number, number, number]): void {
  for (const [dx, dz] of [
    [0, 0],
    [0.1, 0.1],
    [-0.1, 0.1],
  ])
    out.push(at[0] + dx, at[1], at[2] + dz, 0.5, 0.5, 0.5, 1);
}

/**
 * A ship: a hull, a forward main turret (`turret.1`, rest ahead) and an after one (`turret.2`, rest aft), each with
 * its gun, and a secondary on the right (`turret.3`, rest to the right). `named`: the pack names each turret's
 * weapon and gun index (heat3d-wows 0.11.1 packs); else only their numbers (main gun g is turret g + 1). The
 * triangles are written out of part order, so laying them out by part is tested too.
 */
function ship(named: boolean): Template {
  const m = (n: number, weapon: string, gunId: number) => (named ? { n, weapon, gunId } : { n });
  const joints: Joint[] = [
    { kind: 'yaw', pivot: [10, 2, 0], parent: -1, rest: 0, mount: m(1, 'main_gun', 0) },
    { kind: 'pitch', pivot: [11, 2.5, 0], parent: 0, rest: 0, pitch: 0 },
    { kind: 'yaw', pivot: [-10, 2, 0], parent: -1, rest: Math.PI, mount: m(2, 'main_gun', 1) },
    { kind: 'pitch', pivot: [-11, 2.5, 0], parent: 2, rest: Math.PI, pitch: 0 },
    { kind: 'yaw', pivot: [0, 2, 3], parent: -1, rest: Math.PI / 2, mount: m(3, 'secondary_gun', 0) },
  ];
  const v: number[] = [];
  const j: number[] = [];
  const put = (joint: number, at: [number, number, number]) => {
    tri(v, at);
    j.push(joint, joint, joint);
  };
  put(4, [-12, 2.5, 0]); // the after gun's muzzle
  put(0, [0, 0, 0]); // the hull
  put(2, [12, 2.5, 0]); // the forward gun's muzzle
  put(3, [-10, 2, 1]); // the after turret's side
  put(5, [0, 2, 5]); // the secondary, 2 m out to the right
  put(1, [10, 2, 1]); // the forward turret's side
  const fixed = Float32Array.from(v);
  return {
    team: new Float32Array(0),
    fixed,
    fixedN: new Float32Array((fixed.length / 7) * 4),
    teamN: new Float32Array(0),
    min: [-12, 0, -1],
    max: [12, 3, 5],
    anchor: 'ground',
    triangles: fixed.length / 21,
    joints,
    fixedJ: Uint8Array.from(j),
    teamJ: new Uint8Array(0),
  } as Template;
}

interface Row {
  t: number;
  ev: string;
  weapon?: string;
  gunId?: number;
  yaw?: number;
  pitch?: number;
}

/** One ship's rows: positions, and `turret` / `gunfire` rows per gun as heat3d-wows writes them. */
function rows(list: Row[]): Dataset {
  const n = list.length;
  const cat = (name: string, values: string[]): AttributeColumn => {
    const labels = [...new Set(values)];
    return { name, kind: 'category', data: Uint32Array.from(values.map((x) => labels.indexOf(x))), min: 0, max: labels.length - 1, categories: labels } as AttributeColumn;
  };
  const num = (name: string, f: (r: Row) => number | undefined): AttributeColumn => ({ name, kind: 'number', data: Float32Array.from(list, (r) => f(r) ?? NaN), min: -4, max: 4 }) as AttributeColumn;
  return {
    count: n,
    time: Float32Array.from(list, (r) => r.t),
    personId: new Uint32Array(n),
    personLabels: ['ship'],
    timeSorted: true,
    attrs: [cat('event', list.map((r) => r.ev)), cat('weapon', list.map((r) => r.weapon ?? '')), num('gunId', (r) => r.gunId), num('turretYaw', (r) => r.yaw), num('turretPitch', (r) => r.pitch)],
  } as unknown as Dataset;
}

/** The forward gun turning right, the after one left, a secondary synced once; positions in between. */
function battle(): Dataset {
  return rows([
    { t: 0, ev: 'position' },
    { t: 0, ev: 'turret', weapon: 'main_gun', gunId: 0, yaw: 0, pitch: 0 },
    { t: 0, ev: 'turret', weapon: 'main_gun', gunId: 1, yaw: 0, pitch: 0 },
    { t: 0.5, ev: 'turret', weapon: 'secondary_gun', gunId: 0, yaw: -0.4, pitch: 0.05 },
    { t: 1, ev: 'position' },
    { t: 2, ev: 'turret', weapon: 'main_gun', gunId: 0, yaw: 1, pitch: 0.2 },
    { t: 2, ev: 'gunfire', weapon: 'main_gun', gunId: 0 },
    { t: 3, ev: 'position' },
    { t: 4, ev: 'turret', weapon: 'main_gun', gunId: 1, yaw: -0.8, pitch: 0.1 },
  ]);
}

const FRAME: Frame3 = { o: [0, 0, 0], f: [1, 0, 0], r: [0, 0, 1], u: [0, 1, 0] };

/** Where vertex `v` of the template's mesh (its first in part order) lands for the batches, by part. */
function drawn(b: InstanceBatches): number[][] {
  const out: number[][] = [];
  for (const x of b.list) {
    const vb = new VertexBuffer();
    expand(x, vb);
    const pts: number[] = [];
    for (let i = 0; i < vb.count; i++) pts.push(vb.data[i * 7], vb.data[i * 7 + 1], vb.data[i * 7 + 2]);
    out.push(pts);
  }
  return out;
}

describe('ship turrets, each by its own rows', () => {
  it('lays a mesh out part by part: the hull, then each turret with its guns', () => {
    const t = ship(true);
    expect(turretParts(t.joints)).toEqual([0, 2, 4]);
    expect(Array.from(partOfJoints(t.joints))).toEqual([1, 1, 2, 2, 3]);
    const m = meshOf(t);
    expect(Array.from(m.parts!)).toEqual([0, 3, 3, 6, 9, 6, 15, 3]);
    // Every vertex of a turret's part turns about that turret's pivot (kind 1 or 2, pivot x at 12 + 1).
    const pivotX = (v: number) => m.data[v * MESH_STRIDE + 13];
    for (let v = 3; v < 9; v++) expect(pivotX(v)).toBe(10);
    for (let v = 9; v < 15; v++) expect(pivotX(v)).toBe(-10);
    for (let v = 15; v < 18; v++) expect(pivotX(v)).toBe(0);
    expect(m.data[12]).toBe(0);
  });

  it('a figure with one turret keeps its mesh as it was (tanks: one yaw for the figure)', () => {
    const t = ship(true);
    const one: Template = { ...t, joints: t.joints!.slice(0, 2), fixed: t.fixed.slice(0, 9 * 7), fixedJ: Uint8Array.from([0, 0, 0, 1, 1, 1, 2, 2, 2]), fixedN: new Float32Array(36) };
    expect(meshOf(one).parts).toBeUndefined();
  });

  it('matches turrets to guns by the pack\'s weapon and gun index, or by number in an older pack', () => {
    expect(Array.from(mountKeys(ship(true)))).toEqual([gunKey('main_gun', 0), gunKey('main_gun', 1), SECONDARY_GUN + 0]);
    // No weapon in the pack: main gun g is turret.(g + 1) - the secondary numbered after the mains reads as gun 2, which has no rows.
    expect(Array.from(mountKeys(ship(false)))).toEqual([0, 1, 2]);
    const t = ship(true);
    const bare: Template = { ...t, joints: t.joints!.map(({ mount: _m, ...j }) => j as Joint) };
    expect(Array.from(mountKeys(bare))).toEqual([NO_MOUNT, NO_MOUNT, NO_MOUNT]);
  });

  it('reads each gun\'s rows apart, radians, linear between its own two rows', () => {
    const g = mountsOf(battle())!;
    expect(g.has(0)).toBe(true);
    const now = { yaw: NaN, pitch: NaN };
    expect(g.at(0, gunKey('main_gun', 0), 1, now)).toBe(true);
    expect(now.yaw).toBeCloseTo(0.5);
    expect(now.pitch).toBeCloseTo(0.1);
    // Gun 1's rows are its own: at 1 s a quarter of the way from 0 to -0.8, untouched by gun 0's row at 2 s.
    g.at(0, gunKey('main_gun', 1), 1, now);
    expect(now.yaw).toBeCloseTo(-0.2);
    // Before its first row: the first; after its last: the last.
    g.at(0, SECONDARY_GUN, 0, now);
    expect(now.yaw).toBeCloseTo(-0.4);
    g.at(0, gunKey('main_gun', 0), 9, now);
    expect(now.yaw).toBeCloseTo(1);
    expect(g.at(0, gunKey('main_gun', 4), 1, now)).toBe(false);
    expect(Array.from(g.shots(0, gunKey('main_gun', 0))!)).toEqual([6]);
  });

  it('turns each turret from its own rest: the after turret aft, turned left when its rows say right of aft', () => {
    const t = ship(true);
    const m = meshOf(t);
    const b = new InstanceBatches();
    addTurretParts(b, m, t, mountsOf(battle())!, 0, 2, FRAME, 1, [1, 1, 1], 1, NO_PITCH);
    expect(b.list.map((x) => [x.first, x.verts])).toEqual([
      [0, 3],
      [3, 6],
      [9, 6],
      [15, 3],
    ]);
    const [hull, fwd, aft, sec] = drawn(b);
    expect(hull.slice(0, 3)).toEqual([0, 0, 0]);
    // Forward gun at 2 s: turned 1 rad right (+z) of ahead, raised 0.2 rad; its muzzle 2 m from the ring, 1.5 m from the trunnion.
    const [fx, fy, fz] = fwd.slice(0, 3);
    expect(Math.atan2(fz, fx - 10)).toBeCloseTo(1, 2);
    expect(fy).toBeCloseTo(2.5 + Math.sin(0.2), 3);
    // After gun at 2 s: half way to -0.8 from its rest (aft), so 0.4 rad left of aft: toward +z seen from above.
    const [ax, , az] = aft.slice(0, 3);
    expect(Math.atan2(az, ax + 10)).toBeCloseTo(Math.PI - 0.4, 2);
    // The secondary: its synced -0.4 from its rest (right), 2 m out.
    expect(Math.atan2(sec[2] - 3, sec[0])).toBeCloseTo(Math.PI / 2 - 0.4, 2);
  });

  it('leaves a turret without rows as built: the after turret stays facing aft', () => {
    const t = ship(true);
    const d = rows([
      { t: 0, ev: 'position' },
      { t: 0, ev: 'turret', weapon: 'main_gun', gunId: 0, yaw: 0.3, pitch: 0 },
    ]);
    const b = new InstanceBatches();
    addTurretParts(b, meshOf(t), t, mountsOf(d)!, 0, 0, FRAME, 1, [1, 1, 1], 1, NO_PITCH);
    const aft = drawn(b)[2];
    expect(aft[0]).toBeCloseTo(-12);
    expect(aft[2]).toBeCloseTo(0);
  });

  it('the one aim per unit (GPU tracks, hit marks) is the first main gun\'s, in radians', () => {
    const aim = aimOf(battle())!;
    const now = { yaw: NaN, pitch: NaN };
    // Row 4 (a position at 1 s): gun 0 half way from 0 to 1 rad - not degrees, not gun 1's or the secondary's rows.
    aim.at(4, 1, now);
    expect(now.yaw).toBeCloseTo(0.5);
    expect(now.pitch).toBeCloseTo(0.1);
    aim.at(8, 4, now);
    expect(now.yaw).toBeCloseTo(1);
  });

  it('flashes the muzzle of the gun that fired, where its turret points it, for a moment', () => {
    const t = ship(true);
    const g = mountsOf(battle())!;
    const flashes: number[][] = [];
    const at = (time: number, fr: Frame3 = FRAME) => {
      flashes.length = 0;
      addTurretParts(new InstanceBatches(), meshOf(t), t, g, 0, time, fr, 1, [1, 1, 1], 1, NO_PITCH, undefined, (x, y, z, r, a) => flashes.push([x, y, z, r, a]));
      return flashes.slice();
    };
    expect(at(1.9)).toEqual([]);
    const [f] = at(2.1);
    // Gun 0 (the forward turret) fired at 2 s: its muzzle 1.1 m from the trunnion (its triangle's far end), 1 m ahead
    // of the ring, turned 1 rad right, raised 0.2 rad.
    const l = 1 + 1.1 * Math.cos(0.2);
    expect(f[0]).toBeCloseTo(10 + l * Math.cos(1), 2);
    expect(f[2]).toBeCloseTo(l * Math.sin(1), 2);
    expect(f[1]).toBeCloseTo(2.5 + 1.1 * Math.sin(0.2), 2);
    expect(f[4]).toBeGreaterThan(0.5);
    expect(at(2 + FLASH_SECONDS + 0.01)).toEqual([]);
    // On a ship heading east (forward +z in the world) the flash goes with it.
    const [e] = at(2.1, { o: [100, 0, 50], f: [0, 0, 1], r: [-1, 0, 0], u: [0, 1, 0] });
    expect(e[2]).toBeCloseTo(50 + 10 + l * Math.cos(1), 2);
    expect(e[0]).toBeCloseTo(100 - l * Math.sin(1), 2);
  });

  it('keeps a hit mark on the after turret it struck, turning with that turret\'s own rows', () => {
    const t = ship(true);
    // One mark on the after gun's muzzle (as built), struck at 1 s; the figure's turret parts and their guns.
    const m: HitMarks = {
      count: 1,
      time: Float64Array.of(1),
      person: Int32Array.of(0),
      session: Int32Array.of(-1),
      local: Float32Array.of(-12, 2.5, 0),
      normal: Float32Array.of(0, 1, 0),
      dir: new Float32Array(3).fill(NaN),
      calibre: Float32Array.of(150),
      outcome: Uint8Array.of(0),
      explosive: new Uint8Array(1),
      kill: new Uint8Array(1),
      body: new Uint8Array(1),
      look: Uint8Array.of(lookOf('damage', 1)),
      turret: Float32Array.of(-10, 0, Math.PI),
      yawHit: Float32Array.of(NaN),
      hit: Int32Array.of(1),
      row: Int32Array.of(-1),
      vehicle: Int32Array.of(0),
      vehicles: [{ figure: '', marks: [0], done: true, asked: true, keys: mountKeys(t) }],
      persons: new Int32Array(0),
      start: new Int32Array(1),
      marks: new Int32Array(0),
      largest: new Float32Array(0),
      scale: 1,
      scaleAsked: true,
      part: Uint8Array.of(2),
    };
    indexByUnit(m);
    const v: MarkView = {
      t: 2,
      seconds: Infinity,
      float: false,
      session: -1,
      eye: [0, 50, 200],
      pixelSize: () => 0.001,
      units: 1,
      markScale: 1,
      dataset: battle(),
      poseOf: (_p: number, _b: number, o: MarkPose) => {
        o.x = o.y = o.z = 0;
        o.f[0] = 1;
        o.f[1] = o.f[2] = 0;
        o.u[1] = 1;
        o.u[0] = o.u[2] = 0;
        o.row = -1;
        return true;
      },
    };
    const out = new VertexBuffer();
    expect(new HitMarkLayer().build(m, v, out)).toBe(1);
    let x = 0, z = 0;
    for (let i = 0; i < out.count; i++) {
      x += out.data[i * 7];
      z += out.data[i * 7 + 2];
    }
    // The after turret at 2 s: 0.4 rad left of aft (its rows), the mark carried round with it about its ring.
    expect(x / out.count).toBeCloseTo(-10 - 2 * Math.cos(0.4), 1);
    expect(z / out.count).toBeCloseTo(2 * Math.sin(0.4), 1);
  });
});
