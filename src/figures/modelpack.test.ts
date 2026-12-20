import { describe, expect, it } from 'vitest';
import { figureFromModelGlb, isOwnModel, kinFor, modelVariantName, packSide, platesFromModelGlb, sidesMeet, vehicleKey, type ModelPackIndex } from './modelpack';
import { buildMeshFigure } from './meshfig';
import { installModelPackIndex, installModelPackIndexJob, ownGameModel, ownGameModelNamed, ownModelIn, packGameOf, removeFigurePack } from './figurepack';
import type { Template } from './kit';

/** A box as a glb mesh: 8 corners, 12 triangles. */
function box(lo: number[], hi: number[]): { p: Float32Array; i: Uint16Array } {
  const p = new Float32Array(24);
  for (let c = 0; c < 8; c++) {
    p[c * 3] = c & 1 ? hi[0] : lo[0];
    p[c * 3 + 1] = c & 2 ? hi[1] : lo[1];
    p[c * 3 + 2] = c & 4 ? hi[2] : lo[2];
  }
  const i = new Uint16Array([0, 1, 3, 0, 3, 2, 4, 6, 7, 4, 7, 5, 0, 4, 5, 0, 5, 1, 2, 3, 7, 2, 7, 6, 0, 2, 6, 0, 6, 4, 1, 5, 7, 1, 7, 3]);
  return { p, i };
}

type BoxPart = { lo: number[]; hi: number[]; extras?: object };

/**
 * A synthetic unit file in the pack layout: by default a hull, running gear, a turret and a gun, at two levels of
 * detail; `dm` regions under a `dm` node.
 */
function syntheticGlb(given?: Record<string, BoxPart>, dm: Record<string, BoxPart> = {}): Uint8Array {
  const parts: Record<string, BoxPart> = given ?? {
    hull: { lo: [-3, 0.4, -1.5], hi: [3, 1.6, 1.5] },
    gear: { lo: [-3, 0, -1.6], hi: [3, 0.6, 1.6] },
    turret: { lo: [-1, 1.6, -1], hi: [1, 2.3, 1], extras: { joint: 'yaw', pivot: [0.2, 1.6, 0] } },
    gun: { lo: [1, 1.9, -0.1], hi: [4.5, 2.1, 0.1], extras: { joint: 'pitch', pivot: [1.0, 2.0, 0], parent: 'turret' } },
  };
  const chunks: Uint8Array[] = [];
  let size = 0;
  const views: object[] = [];
  const accessors: object[] = [];
  const meshes: object[] = [];
  const nodes: { name: string; mesh?: number; children?: number[]; extras?: object }[] = [{ name: 'unit', children: [], extras: { anchor: 'ground' } }];
  const add = (b: Uint8Array) => {
    views.push({ buffer: 0, byteOffset: size, byteLength: b.length });
    chunks.push(b);
    size += (b.length + 3) & ~3;
    if (b.length & 3) chunks.push(new Uint8Array(4 - (b.length & 3)));
    return views.length - 1;
  };
  const mesh = (q: BoxPart) => {
    const { p, i } = box(q.lo, q.hi);
    accessors.push({ bufferView: add(new Uint8Array(p.buffer)), componentType: 5126, count: 8, type: 'VEC3' });
    accessors.push({ bufferView: add(new Uint8Array(i.buffer)), componentType: 5123, count: 36, type: 'SCALAR' });
    meshes.push({ primitives: [{ attributes: { POSITION: accessors.length - 2 }, indices: accessors.length - 1 }] });
    return meshes.length - 1;
  };
  if (Object.keys(dm).length) {
    const di = nodes.push({ name: 'dm', children: [] }) - 1;
    for (const [name, q] of Object.entries(dm)) nodes[di].children!.push(nodes.push({ name: `dm:${name}`, mesh: mesh(q), ...(q.extras ? { extras: q.extras } : {}) }) - 1);
  }
  for (let l = 0; l < 2; l++) {
    const li = nodes.push({ name: `lod${l}`, children: [] }) - 1;
    nodes[0].children!.push(li);
    for (const [name, q] of Object.entries(parts)) {
      const { p, i } = box(q.lo, q.hi);
      accessors.push({ bufferView: add(new Uint8Array(p.buffer)), componentType: 5126, count: 8, type: 'VEC3' });
      accessors.push({ bufferView: add(new Uint8Array(i.buffer)), componentType: 5123, count: 36, type: 'SCALAR' });
      meshes.push({ primitives: [{ attributes: { POSITION: accessors.length - 2 }, indices: accessors.length - 1 }] });
      nodes[li].children!.push(nodes.push({ name, mesh: meshes.length - 1, ...(q.extras ? { extras: q.extras } : {}) }) - 1);
    }
  }
  let js = new TextEncoder().encode(JSON.stringify({ asset: { version: '2.0' }, nodes, meshes, accessors, bufferViews: views, buffers: [{ byteLength: size }] }));
  if (js.length & 3) js = new Uint8Array([...js, ...new Array(4 - (js.length & 3)).fill(32)]);
  const bin = new Uint8Array(size);
  let o = 0;
  for (const c of chunks) {
    bin.set(c, o);
    o += c.length;
  }
  const out = new Uint8Array(12 + 8 + js.length + 8 + bin.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, out.length, true);
  dv.setUint32(12, js.length, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(js, 20);
  dv.setUint32(20 + js.length, bin.length, true);
  dv.setUint32(24 + js.length, 0x004e4942, true);
  out.set(bin, 28 + js.length);
  return out;
}

describe('model pack', () => {
  it("names a ship's turrets for the data's rows per gun: number, weapon and gun index from the pack (`mounts.ts`)", () => {
    const m = figureFromModelGlb(
      syntheticGlb({
        hull: { lo: [-30, 0, -4], hi: [30, 6, 4] },
        'turret.1': { lo: [18, 6, -2], hi: [22, 8, 2], extras: { joint: 'yaw', pivot: [20, 6, 0], rest: 0, weapon: 'main_gun', gunId: 0, hp: 'HP_AGM_1' } },
        'turret.2': { lo: [-22, 6, -2], hi: [-18, 8, 2], extras: { joint: 'yaw', pivot: [-20, 6, 0], rest: Math.PI } },
        'turret.3': { lo: [0, 6, 3], hi: [1, 7, 4], extras: { joint: 'yaw', pivot: [0.5, 6, 3.5], rest: Math.PI / 2, weapon: 'secondary_gun', gunId: 4 } },
      }),
    );
    expect(m.parts.find((p) => p.name === 'turret.1')?.mount).toEqual({ n: 1, weapon: 'main_gun', gunId: 0 });
    expect(m.parts.find((p) => p.name === 'turret.2')?.mount).toEqual({ n: 2 });
    expect(m.parts.find((p) => p.name === 'turret.3')?.mount).toEqual({ n: 3, weapon: 'secondary_gun', gunId: 4 });
    const t: Template = buildMeshFigure(m);
    expect(t.joints?.map((j) => j.mount?.n)).toEqual([1, 2, 3]);
    expect(t.joints?.[2].mount?.weapon).toBe('secondary_gun');
  });

  it('turns a unit file into a jointed mesh figure', () => {
    const m = figureFromModelGlb(syntheticGlb());
    expect(m.parts.map((p) => p.name)).toEqual(['hull', 'gear', 'turret', 'gun']);
    expect(m.parts[2]).toMatchObject({ joint: 'yaw', pivot: [0.2, 1.6, 0] });
    expect(m.parts[3]).toMatchObject({ joint: 'pitch', pivot: [1.0, 2.0, 0], parent: 0 });
    expect(m.lods).toHaveLength(3);
    const t: Template = buildMeshFigure(m);
    expect(t.joints?.map((j) => j.kind)).toEqual(['yaw', 'pitch']);
    expect(t.joints?.[1].parent).toBe(0);
    expect(t.joints?.[0].pivot[1]).toBeCloseTo(1.6, 3);
    // The running gear is drawn in the track colour (the fixed part), the rest takes the team's.
    expect(t.fixed.length / 7).toBe(36);
    expect(t.team.length / 7).toBe(36 * 3);
    // The unit keeps its own origin: the box is the model's, not re-centred.
    expect(t.min[0]).toBeCloseTo(-3, 2);
    expect(t.max[0]).toBeCloseTo(4.5, 2);
    expect(t.coarse?.().triangles).toBeGreaterThan(0);
  });

  it("draws a unit as its own game's model, else another game's model of the same vehicle, else its figure", () => {
    const own = (): Template => ({ team: new Float32Array(0), fixed: new Float32Array(0), min: [0, 0, 0], max: [1, 1, 1], anchor: 'ground', triangles: 0 });
    const catalog: Record<string, { domain: string; cls: string; build: () => Template }> = {
      'm2a4': { domain: 'ground', cls: 'light-tank', build: own },
      't-72b3': { domain: 'ground', cls: 'mbt', build: own },
      mbt: { domain: 'ground', cls: 'mbt', build: own },
    };
    const aliases: Record<string, string> = {
      a_m2a4: 'm2a4',
      a_m2a4_variant: 'm2a4',
      a_t72b3: 't-72b3',
      // Another game's ids of the same vehicles.
      b_t72b3: 't-72b3',
      b_t72b3_own: 't-72b3',
      b_m2a4: 'm2a4',
    };
    const index: ModelPackIndex = {
      version: 1,
      packs: [
        { game: 'gameb', units: { b_t72b3_own: { tag: 'x', name: 'T-72B3' } } },
        {
          game: 'gamea',
          units: {
            a_m2a4_variant: { tag: 'v' },
            a_m2a4: { tag: 'a', name: 'M2A4' },
            a_t72b3: { tag: 't', name: 'T-72B3 mod. 2016' },
            a_new_tank: { tag: 'b', domain: 'ground', type: 'typeMediumTank' },
          },
        },
      ],
    };
    const n = installModelPackIndex(catalog, index, undefined, aliases);
    expect(n).toBe(5);
    // Own models.
    expect(aliases.a_m2a4).toBe(modelVariantName('m2a4', 'gamea', 'a_m2a4'));
    expect(aliases.a_m2a4_variant).toBe('m2a4@model:gamea:a_m2a4_variant');
    expect(aliases.b_t72b3_own).toBe('t-72b3@model:gameb:b_t72b3_own');
    expect(aliases.a_new_tank).toBe('mbt@model:gamea:a_new_tank');
    expect(isOwnModel(aliases.a_m2a4, 'a_m2a4')).toBe(true);
    // Another game's model of the same figure: the shortest id among the units that stand for it.
    expect(aliases.b_m2a4).toBe('m2a4@model:gamea:a_m2a4');
    expect(isOwnModel(aliases.b_m2a4, 'b_m2a4')).toBe(false);
    // The first pack that has a model of the vehicle lends it.
    expect(aliases.b_t72b3).toBe('t-72b3@model:gameb:b_t72b3_own');
    // A real vehicle name the catalogue lacks names the model too.
    expect(aliases[vehicleKey('T-72B3 mod. 2016')]).toBe('t-72b3@model:gamea:a_t72b3');
    expect(aliases[vehicleKey('T-72B3')]).toBe('t-72b3@model:gameb:b_t72b3_own');
    expect(catalog[aliases.a_m2a4]).toBeDefined();
    removeFigurePack(catalog);
    expect(aliases.a_m2a4).toBe('m2a4');
    expect(aliases.b_m2a4).toBe('m2a4');
    expect(aliases[vehicleKey('T-72B3 mod. 2016')]).toBeUndefined();
    expect(catalog['m2a4@model:gamea:a_m2a4']).toBeUndefined();
  });

  it('installs a pack a slice at a time, the aliases changed only at its end', () => {
    const own = (): Template => ({ team: new Float32Array(0), fixed: new Float32Array(0), min: [0, 0, 0], max: [1, 1, 1], anchor: 'ground', triangles: 0 });
    const catalog: Record<string, { domain: string; cls: string; build: () => Template }> = { 't-72b3': { domain: 'ground', cls: 'mbt', build: own } };
    const units: Record<string, { tag: string; name?: string }> = {};
    for (let i = 0; i < 600; i++) units[`u${i}`] = { tag: `t${i}`, name: `T-72B${i}` };
    const aliases: Record<string, string> = { b_t72: 't-72b3', ...Object.fromEntries(Object.keys(units).map((u) => [u, 't-72b3'])) };
    const before = { ...aliases };
    const job = installModelPackIndexJob(catalog, { version: 1, packs: [{ game: 'gamea', units }] }, undefined, aliases);
    let steps = 0;
    let r = job.next();
    while (!r.done) {
      steps++;
      expect(aliases).toEqual(before);
      r = job.next();
    }
    expect(steps).toBeGreaterThan(4);
    expect(r.value).toBe(600);
    expect(aliases.u7).toBe(modelVariantName('t-72b3', 'gamea', 'u7'));
    expect(aliases.b_t72).toBe(modelVariantName('t-72b3', 'gamea', 'u0'));
    removeFigurePack(catalog);
    expect(aliases).toEqual(before);
  });

  it("draws a unit id two games' packs both have as its own game's model, whatever the pack order", () => {
    const own = (): Template => ({ team: new Float32Array(0), fixed: new Float32Array(0), min: [0, 0, 0], max: [1, 1, 1], anchor: 'ground', triangles: 0 });
    const catalog: Record<string, { domain: string; cls: string; build: () => Template }> = {
      'lav-25': { domain: 'ground', cls: 'apc-wheeled', build: own },
      'apc-wheeled': { domain: 'ground', cls: 'apc-wheeled', build: own },
      jeep: { domain: 'ground', cls: 'jeep', build: own },
    };
    const aliases: Record<string, string> = { lav25: 'lav-25' };
    const index: ModelPackIndex = {
      version: 1,
      packs: [
        { game: 'battlefield-4', units: { lav25: { tag: 'a', domain: 'ground', kind: 'ifv', name: 'LAV-25' }, m1abrams: { tag: 'b', domain: 'ground', kind: 'mbt' } } },
        {
          game: 'arma-reforger',
          units: {
            LAV25: { tag: 'c', domain: 'ground', kind: 'apc', name: 'LAV-25' },
            M1025: { tag: 'd', domain: 'ground', kind: 'car' },
            BTR70: { tag: 'e', domain: 'ground', kind: 'apc' },
          },
        },
      ],
    };
    installModelPackIndex(catalog, index, undefined, aliases);
    const bf4 = 'lav-25@model:battlefield-4:lav25';
    const reforger = 'lav-25@model:arma-reforger:lav25';
    // The alias table keeps the first pack's; both are figures.
    expect(aliases.lav25).toBe(bf4);
    expect(catalog[bf4]).toBeDefined();
    expect(catalog[reforger]).toBeDefined();
    // A recording names its own game's units: the game is the pack with the most of them.
    expect(packGameOf(['LAV25', 'M1025', 'BTR70', 'Soldier'])).toBe('arma-reforger');
    expect(packGameOf(['lav25', 'M1Abrams'])).toBe('battlefield-4');
    expect(packGameOf(['Soldier'])).toBeNull();
    // Each game's recording draws the id with its own game's model; an id of one pack alone is the alias table's.
    expect(ownModelIn('arma-reforger', 'LAV25')).toBe(reforger);
    expect(ownModelIn('battlefield-4', 'LAV25')).toBe(bf4);
    expect(ownModelIn('arma-reforger', 'M1025')).toBeUndefined();
    expect(ownModelIn('warthunder', 'LAV25')).toBeUndefined();
    // The recording's own game's model of any of its names, an id of one pack alone too.
    expect(ownGameModel('arma-reforger', 'LAV25')).toBe(reforger);
    expect(ownGameModel('arma-reforger', 'm1025')).toBe(aliases.m1025);
    expect(aliases.m1025).toContain('@model:arma-reforger:');
    expect(ownGameModel('battlefield-4', 'M1025')).toBeUndefined();
    removeFigurePack(catalog);
    expect(ownModelIn('arma-reforger', 'LAV25')).toBeUndefined();
    expect(ownGameModel('arma-reforger', 'M1025')).toBeUndefined();
    expect(aliases.lav25).toBe('lav-25');
  });

  it("draws an Arma 3 vehicle as its own model, not its real counterpart's figure", () => {
    const own = (): Template => ({ team: new Float32Array(0), fixed: new Float32Array(0), min: [0, 0, 0], max: [1, 1, 1], anchor: 'ground', triangles: 0 });
    const catalog: Record<string, { domain: string; cls: string; build: () => Template }> = {
      'patria-amv': { domain: 'ground', cls: 'apc-wheeled', build: own },
      ifv: { domain: 'ground', cls: 'ifv', build: own },
      truck: { domain: 'ground', cls: 'truck', build: own },
      'patrol-boat': { domain: 'sea', cls: 'patrol-boat', build: own },
    };
    const aliases: Record<string, string> = {};
    const truck = (name: string, al: string[]) => ({ tag: name, domain: 'ground', kind: 'truck', name: 'HEMTT', names: [name], aliases: al });
    const index: ModelPackIndex = {
      version: 1,
      packs: [
        // Another game's boat that answers to "motorboat".
        { game: 'othergame', units: { s38: { tag: 'w', domain: 'sea', kind: 'boat', name: 'S-38', aliases: ['motorboat'] } } },
        {
          game: 'arma3',
          units: {
            B_APC_Wheeled_01_cannon_F: { tag: 'a', domain: 'ground', kind: 'ifv', name: 'Patria AMV', names: ['AMV-7 Marshall'], aliases: ['amv-7 marshall'] },
            // Two classes of one file list each other; a display name with a space at its end.
            B_Truck_01_box_F: truck('HEMTT Box', ['B_Truck_01_Repair_F', 'hemtt box']),
            B_Truck_01_Repair_F: truck('HEMTT Repair', ['B_Truck_01_box_F', 'hemtt repair']),
            B_Truck_01_fuel_F: truck('HEMTT Fuel ', ['hemtt fuel ']),
            // No real counterpart: its display name is its name, no alias.
            C_Boat_Civil_01_F: { tag: 'b', domain: 'sea', kind: 'boat', name: 'Motorboat' },
          },
        },
      ],
    };
    installModelPackIndex(catalog, index, undefined, aliases);
    const model = 'ifv@model:arma3:b_apc_wheeled_01_cannon_f';
    // The recording names it "Patria AMV" (Unit, the real vehicle: a figure of its own) and "AMV-7 Marshall" (Vehicle).
    expect(packGameOf(['Patria AMV', 'AMV-7 Marshall'])).toBe('arma3');
    expect(ownGameModel('arma3', 'AMV-7 Marshall')).toBe(model);
    expect(ownGameModel('arma3', 'b_apc_wheeled_01_cannon_f')).toBe(model);
    expect(ownGameModel('warthunder', 'AMV-7 Marshall')).toBeUndefined();
    expect(ownGameModel('arma3', 'HEMTT Repair')).toBe('truck@model:arma3:b_truck_01_repair_f');
    expect(ownGameModel('arma3', 'HEMTT Fuel')).toBe('truck@model:arma3:b_truck_01_fuel_f');
    // By name only after every id: "HEMTT" is the first HEMTT's; "Motorboat" this game's, not the other game's boat.
    expect(ownGameModel('arma3', 'HEMTT')).toBeUndefined();
    expect(ownGameModelNamed('arma3', 'HEMTT')).toBe('truck@model:arma3:b_truck_01_box_f');
    expect(ownGameModel('arma3', 'Motorboat')).toBeUndefined();
    expect(ownGameModelNamed('arma3', 'Motorboat')).toBe('patrol-boat@model:arma3:c_boat_civil_01_f');
    expect(ownGameModelNamed('arma3', 'Patria AMV')).toBe(model);
    removeFigurePack(catalog);
    expect(ownGameModelNamed('arma3', 'Motorboat')).toBeUndefined();
  });

  it('finds a stand-in figure by the type word when the unit has no alias', () => {
    const figs: Record<string, { domain: string; cls: string }> = {
      'light-tank': { domain: 'ground', cls: 'light-tank' },
      mbt: { domain: 'ground', cls: 'mbt' },
      'ww2-fighter': { domain: 'air', cls: 'ww2-fighter' },
      destroyer: { domain: 'sea', cls: 'destroyer' },
      'transport-helicopter': { domain: 'heli', cls: 'heli-transport' },
      'attack-helicopter': { domain: 'heli', cls: 'heli-attack' },
      'drone-fixed': { domain: 'air', cls: 'drone-fixed' },
      'f-15c': { domain: 'air', cls: 'fighter' },
    };
    const entry = (n: string) => figs[n];
    expect(kinFor('a', { tag: '', domain: 'ground', type: 'typeLightTank' }, entry, {})).toBe('light-tank');
    expect(kinFor('a', { tag: '', domain: 'air', type: 'typeFighter' }, entry, {})).toBe('ww2-fighter');
    expect(kinFor('a', { tag: '', domain: 'sea', type: 'typeDestroyer' }, entry, {})).toBe('destroyer');
    // A helicopter is never a fighter's kin, whichever way its game words it (War Thunder: kind helicopter, type
    // typeFighter; Reforger: domain air, kind heli-transport; DCS: domain heli).
    expect(kinFor('a', { tag: '', domain: 'air', kind: 'helicopter', type: 'typeFighter' }, entry, {})).toBe('transport-helicopter');
    expect(kinFor('a', { tag: '', domain: 'air', kind: 'heli-transport', type: 'heli-transport helicopter' }, entry, {})).toBe('transport-helicopter');
    expect(kinFor('a', { tag: '', domain: 'heli', kind: 'heli-attack', type: 'heli-attack helicopter' }, entry, {})).toBe('attack-helicopter');
    expect(kinFor('a', { tag: '', domain: 'air', kind: 'uav', type: 'uav' }, entry, {})).toBe('drone-fixed');
    // Its alias is taken only when that figure is of its side.
    expect(kinFor('mi8', { tag: '', domain: 'heli', kind: 'heli-transport' }, entry, { mi8: 'f-15c' })).toBe('transport-helicopter');
    expect(kinFor('f15', { tag: '', domain: 'air', kind: 'fighter' }, entry, { f15: 'f-15c' })).toBe('f-15c');
    // Static objects and items stand for no unit.
    expect(kinFor('barrier', { tag: '', domain: 'ground', kind: 'static', type: 'static' }, entry, {})).toBeNull();
    expect(kinFor('knife', { tag: '', domain: 'item', kind: 'knife' }, entry, {})).toBeNull();
  });

  it('draws a munition model on the replay\'s munition figure only (DCS weapons: domain missile)', () => {
    const figs: Record<string, { domain: string; cls: string }> = { 'aim-120c': { domain: 'missile', cls: 'aam' }, 'f-15c': { domain: 'air', cls: 'fighter' } };
    const entry = (n: string) => figs[n];
    expect(packSide({ domain: 'missile', kind: 'missile' })).toBe('missile');
    expect(kinFor('aim_120c', { tag: '', domain: 'missile', kind: 'missile' }, entry, { aim_120c: 'aim-120c' })).toBe('aim-120c');
    // never on an aircraft's figure, and an aircraft's model never on a munition's
    expect(kinFor('aim_120c', { tag: '', domain: 'missile', kind: 'missile' }, entry, { aim_120c: 'f-15c' })).toBeNull();
    expect(kinFor('f15', { tag: '', domain: 'air', kind: 'fighter' }, entry, { f15: 'aim-120c' })).toBe(null);
    expect(sidesMeet('missile', 'missile')).toBe(true);
    expect(sidesMeet('missile', 'air')).toBe(false);
  });

  it('places a pack unit by one of its aliases, and a munition nobody names by its class (DCS AGM_65D, X_59M)', () => {
    const figs: Record<string, { domain: string; cls: string }> = { 'agm-65d': { domain: 'missile', cls: 'agm' }, 'mk-82': { domain: 'missile', cls: 'bomb' }, 'drop-tank': { domain: 'missile', cls: 'drop-tank' } };
    const entry = (n: string) => figs[n];
    const byClass = (c: string) => Object.keys(figs).find((n) => figs[n].cls === c) ?? null;
    // the catalogue knows only the hyphen spelling the pack lists as an alias
    expect(kinFor('agm_65d', { tag: '', domain: 'missile', kind: 'missile', aliases: ['AGM-65D'] }, entry, { 'agm-65d': 'agm-65d' }, byClass)).toBe('agm-65d');
    expect(kinFor('x_59m', { tag: '', domain: 'missile', kind: 'missile' }, entry, {}, byClass)).toBe('agm-65d');
    expect(kinFor('fab_1500', { tag: '', domain: 'missile', kind: 'bomb', type: 'bomb' }, entry, {}, byClass)).toBe('mk-82');
    expect(kinFor('ptb_1150', { tag: '', domain: 'missile', kind: 'store', type: 'store' }, entry, {}, byClass)).toBe('drop-tank');
  });

  it('tells the sides apart: helicopters, aircraft, drones, ground, sea', () => {
    expect(packSide({ domain: 'air', kind: 'helicopter', type: 'typeFighter' })).toBe('heli');
    expect(packSide({ domain: 'air', kind: 'fighter' })).toBe('air');
    expect(packSide({ domain: 'air', kind: 'uav' })).toBe('drone');
    expect(packSide({ domain: 'ground', kind: 'static' })).toBe('static');
    expect(sidesMeet('heli', 'air')).toBe(false);
    expect(sidesMeet('air', 'heli')).toBe(false);
    expect(sidesMeet('drone', 'air')).toBe(false);
    expect(sidesMeet('heli', 'air', 'tiltrotor')).toBe(true);
    expect(sidesMeet('static', 'ground')).toBe(false);
  });

  it("lends another game's model only to a unit of its side, on that unit's own figure", () => {
    const own = (): Template => ({ team: new Float32Array(0), fixed: new Float32Array(0), min: [0, 0, 0], max: [1, 1, 1], anchor: 'ground', triangles: 0 });
    const catalog: Record<string, { domain: string; cls: string; build: () => Template }> = {
      'mi-8mtv2': { domain: 'heli', cls: 'heli-transport', build: own },
      'transport-helicopter': { domain: 'heli', cls: 'heli-transport', build: own },
      'ww2-fighter': { domain: 'air', cls: 'ww2-fighter', build: own },
      typhoon: { domain: 'air', cls: 'multirole', build: own },
      truck: { domain: 'ground', cls: 'truck', build: own },
    };
    const aliases: Record<string, string> = { 'mi-8mt': 'mi-8mtv2', typhoon: 'typhoon', container_20ft: 'truck' };
    const index: ModelPackIndex = {
      version: 1,
      packs: [
        {
          game: 'gamer',
          units: {
            // A helicopter its game words as an aircraft.
            mi8mt_armed: { tag: 'a', domain: 'air', kind: 'heli-transport', type: 'heli-transport helicopter', name: 'Mi-8MT' },
            // A truck called like a fighter.
            typhoon_truck: { tag: 'b', domain: 'ground', kind: 'truck', type: 'truck', name: 'Typhoon' },
            // A static object.
            container_20ft_x: { tag: 'c', domain: 'ground', kind: 'static', type: 'static', name: 'Container_20ft' },
          },
        },
      ],
    };
    installModelPackIndex(catalog, index, undefined, aliases);
    // Its own variant sits on a helicopter's figure, and another game's Mi-8MT gets the model on its own figure.
    expect(aliases.mi8mt_armed).toBe('transport-helicopter@model:gamer:mi8mt_armed');
    expect(aliases['mi-8mt']).toBe('mi-8mtv2@model:gamer:mi8mt_armed');
    expect(catalog[aliases['mi-8mt']]?.domain).toBe('heli');
    // The truck's model is no fighter's.
    expect(aliases.typhoon).toBe('typhoon');
    // The static object is not installed at all.
    expect(aliases.container_20ft_x).toBeUndefined();
    expect(aliases.container_20ft).toBe('truck');
    removeFigurePack(catalog);
    expect(aliases['mi-8mt']).toBe('mi-8mtv2');
    expect(catalog['mi-8mtv2@model:gamer:mi8mt_armed']).toBeUndefined();
  });

  it("keeps antennas out of the figure size and folds an aircraft's landing gear on its own joint", () => {
    const m = figureFromModelGlb(
      syntheticGlb({
        hull: { lo: [-5, 1, -1], hi: [5, 3, 1] },
        aerial: { lo: [0, 3, -0.01], hi: [0.02, 6, 0.01] },
        gear: { lo: [-1, 0, -1], hi: [1, 1, 1], extras: { retract: true, pivot: [0, 1, 0] } },
      }),
    );
    expect(m.parts.map((p) => p.name)).toEqual(['hull', 'aerial', 'gear']);
    expect(m.parts[2]).toMatchObject({ joint: 'gear', pivot: [0, 1, 0] });
    expect(m.box[4]).toBeCloseTo(6, 3);
    expect(m.bounds?.[4]).toBeCloseTo(3, 3);
    const t = buildMeshFigure(m);
    expect(t.max[1]).toBeCloseTo(3, 2);
    expect(t.joints?.map((j) => j.kind)).toEqual(['gear']);
    // A ground unit's gear stays running gear in the track colour, on no joint.
    const g = figureFromModelGlb(syntheticGlb());
    expect(g.parts[1]).toMatchObject({ name: 'gear', track: true });
  });

  it('reads hit regions of every game: direction zones, pieces, hit zones by thickness', () => {
    const plates = platesFromModelGlb(
      syntheticGlb(undefined, {
        turret_front: { lo: [0, 1.6, -1], hi: [1, 2.3, 1], extras: { part: 'turret', group: 'zone', zone: 'front', hp: 1000, shield: 175 } },
        piece3: { lo: [-3, 0.4, -1.5], hi: [-2, 1, -1], extras: { part: 'hull', group: 'piece', hp: 100, material: 'Main' } },
        armour_armor_5mm: { lo: [-3, 0.4, -1.5], hi: [3, 1.6, 1.5], extras: { part: 'armor_5mm', group: 'armour', material: 'armor_5mm', thickness: 5 } },
      }),
    );
    expect(plates.map((p) => [p.name, p.part, p.group, p.zone ?? null, p.mm ?? null])).toEqual([
      ['turret_front', 'turret', 'zone', 'front', null],
      ['piece3', 'hull', 'piece', null, null],
      ['armour_armor_5mm', 'hull', 'armour', null, 5],
    ]);
    expect(plates[0].hp).toBe(1000);
  });

  it('gives a model without a damage model its outer surface: hull, turret and gun, not the gear', () => {
    const plates = platesFromModelGlb(syntheticGlb());
    expect(plates.map((p) => [p.name, p.part, p.group])).toEqual([
      ['hull', 'hull', 'outer'],
      ['turret', 'turret', 'outer'],
      ['gun', 'gun', 'outer'],
    ]);
    expect(plates[0].idx.length).toBe(36);
  });
});
