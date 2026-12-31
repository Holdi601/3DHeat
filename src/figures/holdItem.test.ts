import { describe, expect, it } from 'vitest';
import { articulate, meshOf, MESH_STRIDE } from './instances';
import { CATALOG } from './catalog';
import { ACTION, EMPTY_HANDS, gaitWord, itemAway, LIMB, parseRig, poseParts, poseWord, readyGrip, stanceWord, WEAPON, type PersonRig } from './personRig';
import { finish, newKit, type Template } from './kit';
import { block } from './parts';
import { holdItem, ITEM_TONE, type ItemLook } from './holdItem';
import { lookFromAtlas } from './itemLook';
import { gripOf, itemFigure, supportOf } from './itemFigure';
import { packSkinUv } from './skinLayout';
import { emptyItem, heldItems, matchItem, normItem } from './heldItems';
import { heldName, splitHeld } from './heldName';
import { ensureHeld, heldFigure, installModelPackIndex, packFigureIndexed, packItems, removeFigurePack, type PackItem } from './figurepack';
import { keyAct, keyActArms, KEY_ACT } from '../render/gpuTracks/personWord';
import type { ModelPackIndex } from './modelpack';

/** A plain standing person 1.8 m tall in an A pose, free arms (a model pack's person). */
function person(): Template {
  const k = newKit();
  const fr = k.fr;
  const c: [number, number, number] = [0.5, 0.5, 0.5];
  for (const z of [-0.1, 0.1]) {
    block(k.fixed, fr, [0, z, 0.25], 0.12, 0.12, 0.5, c);
    block(k.fixed, fr, [0, z, 0.72], 0.14, 0.14, 0.44, c);
  }
  block(k.fixed, fr, [0, 0, 1.2], 0.25, 0.4, 0.6, c);
  block(k.fixed, fr, [0, 0, 1.65], 0.2, 0.2, 0.25, c);
  for (const z of [-1, 1]) {
    block(k.fixed, fr, [0, z * 0.38, 1.42], 0.1, 0.3, 0.1, c);
    block(k.fixed, fr, [0, z * 0.68, 1.42], 0.09, 0.3, 0.09, c);
  }
  const t = finish(k, 'ground');
  t.rig = rig();
  return t;
}

function rig(): PersonRig {
  return parseRig({
    format: 1,
    pose: 'tpose',
    armed: false,
    points: {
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
    },
  })!;
}

/** A rifle a metre long, its grip at the origin, the barrel forward (+x); its stock white (a textured part). */
function rifle(): Template {
  const k = newKit();
  block(k.fixed, k.fr, [0.2, 0, 0.03], 0.8, 0.05, 0.08, [0.1, 0.12, 0.1]);
  block(k.fixed, k.fr, [-0.3, 0, 0], 0.2, 0.05, 0.12, [1, 1, 1]);
  return finish(k, 'centre');
}

const at = [0, 0, 0];
function posed(m: Float32Array, p: number, B: number, C = 0): [number, number, number] {
  articulate(m, p, m[p], m[p + 1], m[p + 2], gaitWord(0, 0), B, true, at, 0, C);
  return [at[0], at[1], at[2]];
}
const limbOf = (m: Float32Array, p: number) => Math.floor(m[p + 19] + 0.0005);
const ready = (extra = 0) => poseWord(1, 0, 0, ACTION.weapon, (WEAPON.ready + extra) / 63);

/** The posed item vertices' spread (0: all at one point, drawn as nothing). */
function spread(m: Float32Array, count: number, B: number, C = 0): number {
  let x0 = Infinity, x1 = -Infinity;
  for (let v = 0; v < count; v++) {
    const p = v * MESH_STRIDE;
    if (limbOf(m, p) !== LIMB.item) continue;
    const q = posed(m, p, B, C);
    x0 = Math.min(x0, q[0]);
    x1 = Math.max(x1, q[0]);
  }
  return x1 - x0;
}

describe('a pack person holding an item', () => {
  it('puts the item last in the fixed part, true size, at the right hand at the ready, in its own colours', () => {
    const p = person();
    const r = rifle();
    const t = holdItem(p, r);
    const iv = (r.team.length + r.fixed.length) / 7;
    expect(t.held).toBe(iv);
    expect(t.fixed.length).toBe(p.fixed.length + iv * 7);
    expect(t.triangles).toBe(p.triangles + iv / 3);
    // Its bounds stay the person's (the size on screen and the ring under the feet do not change).
    expect(t.min).toEqual(p.min);
    expect(t.max).toEqual(p.max);
    const grip = readyGrip(p.rig!, p.min[1])!;
    const pv = p.fixed.length / 7;
    let x0 = Infinity, x1 = -Infinity, whites = 0;
    for (let v = pv; v < pv + iv; v++) {
      const o = v * 7;
      x0 = Math.min(x0, t.fixed[o] - grip[0]);
      x1 = Math.max(x1, t.fixed[o] - grip[0]);
      if (t.fixed[o + 3] === Math.fround(ITEM_TONE[0])) whites++;
      expect(t.fixed[o + 3]).toBeLessThan(0.85);
    }
    // A metre long from the stock to the muzzle, along the person's forward.
    expect(x1 - x0).toBeCloseTo(1.0, 5);
    expect(whites).toBeGreaterThan(0);
    // The grip before the body at the hip, on the right.
    expect(grip[0]).toBeGreaterThan(0.15);
    expect(grip[1]).toBeGreaterThan(0.8);
    expect(grip[1]).toBeLessThan(1.45);
    expect(grip[2]).toBeGreaterThan(-0.05);
  });

  it('rigs the item as the held item, and at the ready the right hand is on its grip', () => {
    const t = holdItem(person(), rifle());
    const m = meshOf(t);
    expect(m.person).toBe(true);
    const items: number[] = [];
    let hand = -1;
    let low = Infinity;
    for (let v = 0; v < m.count; v++) {
      const p = v * MESH_STRIDE;
      const limb = limbOf(m.data, p);
      if (limb === LIMB.item) {
        items.push(p);
        // Wholly turned with it: no blend into the body.
        expect(m.data[p + 19] - limb).toBeCloseTo(0.99, 5);
        expect(m.data[p + 20]).toBe(1);
      } else if (limb === LIMB.armR && m.data[p + 1] < low) {
        low = m.data[p + 1];
        hand = p;
      }
    }
    expect(items.length).toBe(t.held);
    // Posed at the ready the item does not turn: its grip (each vertex less its place on the item) is at the hand.
    const grip = readyGrip(t.rig!, t.min[1])!;
    const h = posed(m.data, hand, ready());
    for (const p of items.slice(0, 12)) {
      const q = posed(m.data, p, ready());
      const g = [q[0] - (m.data[p] - grip[0]), q[1] - (m.data[p + 1] - grip[1]), q[2] - (m.data[p + 2] - grip[2])];
      expect(Math.hypot(g[0] - h[0], g[1] - h[1], g[2] - h[2])).toBeLessThan(0.12);
    }
  });

  it('is put away while holstered, cowering, with hands up or bound, or with empty hands; held while firing or at the eye', () => {
    const m = meshOf(holdItem(person(), rifle()));
    const n = m.count;
    for (const B of [ready(), poseWord(1, 0, 0, ACTION.weapon, WEAPON.ads / 63), poseWord(1, 0, 0, ACTION.weapon, WEAPON.low / 63), poseWord(1, 0, 0, ACTION.fire, 0.5), poseWord(1, 0, 0, 0, 0)]) expect(spread(m.data, n, B)).toBeGreaterThan(0.5);
    for (const B of [
      poseWord(1, 0, 0, ACTION.weapon, WEAPON.holstered / 63),
      poseWord(1, 0, 0, ACTION.weapon, WEAPON.cower / 63),
      poseWord(1, 0, 0, ACTION.surrender, 1),
      poseWord(1, 0, 0, ACTION.cuffed, 1),
      ready(EMPTY_HANDS),
      poseWord(1, 0, 0, ACTION.weapon, EMPTY_HANDS / 63),
    ])
      expect(spread(m.data, n, B)).toBeLessThan(1e-6);
    // Lying with it at the ready: still in the hands.
    expect(spread(m.data, n, ready(), stanceWord(2, false, 0, 0))).toBeGreaterThan(0.5);
  });

  it('poses the arms of empty hands as the state says, and cowers with them', () => {
    const m = meshOf(holdItem(person(), rifle()));
    let hand = -1;
    let low = Infinity;
    let foot = -1;
    for (let v = 0; v < m.count; v++) {
      const p = v * MESH_STRIDE;
      if (limbOf(m.data, p) === LIMB.armR && m.data[p + 1] < low) {
        low = m.data[p + 1];
        hand = p;
      }
      if (limbOf(m.data, p) === LIMB.upperFree && foot < 0) foot = p;
    }
    expect(posed(m.data, hand, ready(EMPTY_HANDS))).toEqual(posed(m.data, hand, ready()));
    const cower = poseWord(1, 0, 0, ACTION.weapon, WEAPON.cower / 63);
    const cowerEmpty = poseWord(1, 0, 0, ACTION.weapon, (WEAPON.cower + EMPTY_HANDS) / 63);
    expect(posed(m.data, foot, cowerEmpty)).toEqual(posed(m.data, foot, cower));
    expect(posed(m.data, foot, cower)[1]).toBeLessThan(posed(m.data, foot, ready())[1] - 0.1);
  });

  it('never puts away the weapon a built figure holds as its own', () => {
    const m = meshOf(CATALOG['op-ash-rifle-attack'].build());
    let held = 0;
    for (let v = 0; v < m.count; v++) if (limbOf(m.data, v * MESH_STRIDE) === LIMB.hold) held++;
    expect(held).toBeGreaterThan(0);
    let x0 = Infinity, x1 = -Infinity;
    for (let v = 0; v < m.count; v++) {
      const p = v * MESH_STRIDE;
      if (limbOf(m.data, p) !== LIMB.hold) continue;
      const q = posed(m.data, p, poseWord(1, 0, 0, ACTION.weapon, (WEAPON.holstered + EMPTY_HANDS) / 63));
      x0 = Math.min(x0, q[1]);
      x1 = Math.max(x1, q[1]);
    }
    expect(x1 - x0).toBeGreaterThan(0.05);
  });

  it('leaves a person that cannot hold one as it is', () => {
    const p = person();
    expect(holdItem(p, null)).toBe(p);
    const armed = person();
    armed.rig = { ...armed.rig!, armed: true };
    expect(holdItem(armed, rifle())).toBe(armed);
    const bare = person();
    delete bare.rig;
    expect(holdItem(bare, rifle())).toBe(bare);
    // Held once, never twice.
    const once = holdItem(person(), rifle());
    expect(holdItem(once, rifle())).toBe(once);
  });

  it('holds the coarse build in the coarse build, the far one in a far build with a rig, nothing in one without', () => {
    const p = person();
    const c = person();
    const far = person();
    delete far.rig;
    p.coarse = () => c;
    p.far = () => far;
    const r = rifle();
    const rc = rifle();
    r.coarse = () => rc;
    const t = holdItem(p, r);
    expect(t.coarse!().held).toBe((rc.team.length + rc.fixed.length) / 7);
    expect(t.coarse!()).toBe(t.coarse!());
    expect(t.far!()).toBe(far);
    const rigged = person();
    p.far = () => rigged;
    const t2 = holdItem(p, r);
    expect(t2.far!().held).toBeGreaterThan(0);
    expect(t2.far!()).toBe(t2.far!());
    // A build that is its own coarse build (a full-detail model's second) is the held figure itself.
    const self = person();
    self.coarse = () => self;
    const h = holdItem(self, r);
    expect(h.coarse!()).toBe(h);
  });
});

describe('the item in the hands, row by row', () => {
  const ids = ['Primary_G3A4', 'Primary_G3A3', 'Primary_S_G3A3', 'Primary_SawnOff', 'Primary_Calico', 'Primary_BRN180', 'Secondary_Makarov', 'Secondary_Makarov_2Handed', 'Secondary_Python_V2', 'Secondary_S_Python', 'Launcher_M320', 'Launcher_M320_Gas', 'Launcher_M320_Bang', 'Device_Tablet', 'Grenade_CSGas_V2', 'Grenade_Flashbang_V2'];
  const items: PackItem[] = ids.map((id) => ({ id, names: [id.replace(/^[A-Za-z]+_/, ''), `SK_${id}`], model: `item@model:readyornot:${id.toLowerCase()}` }));

  it('takes names apart from case, punctuation, the slot words and the version', () => {
    expect(normItem('Secondary_Python_V2')).toBe('python');
    expect(normItem('Suspect_Makarov2Handed')).toBe('makarov2handed');
    expect(normItem('Secondary_Makarov_2Handed')).toBe('makarov2handed');
    expect(normItem('SawnOff')).toBe('sawnoff');
    expect(normItem('M32A1_Gas')).toBe('m32a1gas');
    for (const e of ['None', '', 'none', ' NONE ']) expect(emptyItem(e)).toBe(true);
    expect(emptyItem('G3A4')).toBe(false);
  });

  it("matches a game's item names on its pack's units, and nothing for one the pack has no model of", () => {
    const m = (n: string) => matchItem(n, items)?.id ?? null;
    expect(m('G3A4')).toBe('Primary_G3A4');
    expect(m('Sawnoff')).toBe('Primary_SawnOff');
    expect(m('Suspect_Makarov2Handed')).toBe('Secondary_Makarov_2Handed');
    expect(m('Python')).toBe('Secondary_Python_V2');
    expect(m('Calico')).toBe('Primary_Calico');
    expect(m('BRN180')).toBe('Primary_BRN180');
    expect(m('Tablet')).toBe('Device_Tablet');
    // The M32A1 has no model: not the M320 (another launcher) in its place, nor a gas grenade.
    expect(m('M32A1_Gas')).toBeNull();
    expect(m('M32A1_Flash')).toBeNull();
    expect(m('None')).toBeNull();
    expect(m('')).toBeNull();
    // A mesh's file name only when it is the same.
    expect(m('SK_Primary_Calico')).toBe('Primary_Calico');
  });

  it('gives each person the item they hold most, empty hands where they hold another or none, and counts what has no model', () => {
    const cats = ['G3A4', 'Tablet', 'None', 'M32A1_Gas', '', 'Python'];
    const states = ['', 'ready', 'low_ready', 'holstered', 'ads'];
    // Person 0: G3A4 at the ready twice, holstered with it four times (not counted), a tablet once, M32A1 once.
    // Person 1: a Python, then nothing in the hands. Person 2: only items without a model.
    const rows: [number, number, number][] = [
      [0, 0, 1],
      [0, 0, 4],
      [0, 0, 3],
      [0, 0, 3],
      [0, 0, 3],
      [0, 0, 3],
      [0, 1, 1],
      [0, 3, 1],
      [1, 5, 2],
      [1, 2, 0],
      [1, 4, 0],
      [2, 3, 1],
    ];
    const attrs = [
      { name: 'item', kind: 'category', data: Uint32Array.from(rows.map((r) => r[1])), categories: cats },
      { name: 'weaponState', kind: 'category', data: Uint32Array.from(rows.map((r) => r[2])), categories: states },
    ] as unknown as Parameters<typeof heldItems>[0]['attrs'];
    const h = heldItems({ attrs, personId: Uint32Array.from(rows.map((r) => r[0])), persons: 3 }, items)!;
    expect(h.model).toEqual(['item@model:readyornot:primary_g3a4', 'item@model:readyornot:secondary_python_v2', '']);
    const E = EMPTY_HANDS;
    expect(Array.from(h.codes)).toEqual([WEAPON.ready, WEAPON.ads, WEAPON.holstered, WEAPON.holstered, WEAPON.holstered, WEAPON.holstered, WEAPON.ready + E, WEAPON.ready + E, WEAPON.low, E, E, WEAPON.ready]);
    expect(h.missing).toEqual(new Map([['M32A1_Gas', 2]]));
    expect(h.matched.get('G3A4')).toBe('Primary_G3A4');
    expect(h.matched.get('Tablet')).toBe('Device_Tablet');
    // No item column, or a pack without items: nothing.
    expect(heldItems({ attrs: attrs.slice(1), personId: Uint32Array.of(0), persons: 1 }, items)).toBeNull();
    expect(heldItems({ attrs, personId: Uint32Array.from(rows.map((r) => r[0])), persons: 3 }, [])).toBeNull();
  });

  it('carries empty hands in the pose word and in a GPU person key', () => {
    for (let st = 0; st <= WEAPON.cower; st++) {
      const code = keyAct(null, null, Uint8Array.of(st + EMPTY_HANDS), 0);
      expect(code).toBe(KEY_ACT.empty + st);
      expect(code).toBeLessThan(16);
      const [act, pr] = keyActArms(code);
      const p = poseParts(poseWord(1, 0, 0, act, pr));
      expect(p.action).toBe(ACTION.weapon);
      const wraw = Math.round(p.progress * 63);
      expect(wraw).toBe(st + EMPTY_HANDS);
      expect(itemAway(p.action, wraw)).toBe(true);
    }
    expect(keyAct(null, null, Uint8Array.of(WEAPON.ads), 0)).toBe(WEAPON.ads);
    expect(itemAway(ACTION.weapon, WEAPON.ads)).toBe(false);
    expect(itemAway(ACTION.fire, 0)).toBe(false);
    expect(itemAway(ACTION.dead, 1)).toBe(false);
  });
});

describe('held figures in the packs', () => {
  it("indexes a pack's weapons and gadgets as items, and names a pack person holding one", () => {
    const own = (): Template => person();
    const catalog: Record<string, { domain: string; cls: string; build: () => Template }> = { soldier: { domain: 'person', cls: 'infantry', build: own } };
    const aliases: Record<string, string> = {};
    const index: ModelPackIndex = {
      version: 1,
      packs: [
        {
          game: 'testgame',
          units: {
            Officer_A: { tag: 'p', domain: 'person', kind: 'swat', type: 'swat officer', rig: { format: 1, armed: false, points: rig().points } },
            Primary_G3A4: { tag: 'w', domain: 'item', kind: 'weapon', type: 'weapon', name: 'G3A4' },
            Device_Tablet: { tag: 'g', domain: 'item', kind: 'gadget', type: 'gadget', name: 'Tablet' },
            Door_A: { tag: 'd', domain: 'item', kind: 'door', type: 'door' },
          },
        },
      ],
    } as ModelPackIndex;
    installModelPackIndex(catalog, index, undefined, aliases);
    try {
      expect(packItems('testgame').map((i) => i.id).sort()).toEqual(['Device_Tablet', 'Primary_G3A4']);
      const g3 = packItems('testgame').find((i) => i.id === 'Primary_G3A4')!;
      expect(g3.model).toBe('item@model:testgame:primary_g3a4');
      expect(packFigureIndexed(g3.model)).toBe(true);
      // Items are no figures of their own.
      expect(catalog[g3.model]).toBeUndefined();
      const personName = Object.keys(catalog).find((n) => n.includes('@model:testgame:officer_a'))!;
      expect(personName).toBeTruthy();
      const name = heldFigure(personName, g3.model)!;
      expect(name).toBe(heldName(personName, g3.model));
      expect(splitHeld(name)).toEqual({ person: personName, item: g3.model });
      expect(catalog[name].domain).toBe('person');
      expect(packFigureIndexed(name)).toBe(true);
      expect(ensureHeld(name)).toBe(true);
      // Not for an item the packs do not have, nor for a figure that is no pack person.
      expect(heldFigure(personName, 'item@model:testgame:nothing')).toBeNull();
      expect(heldFigure('soldier', g3.model)).toBeNull();
    } finally {
      removeFigurePack(catalog);
    }
  });
});

describe('a held item in the shaders', () => {
  const m = meshOf(holdItem(person(), rifle())).data;
  const picks: number[] = [];
  for (let o = 0; o < m.length && picks.length < 6; o += MESH_STRIDE) if (limbOf(m, o) === LIMB.item) picks.push(o);
  // Every weapon state with and without empty hands, hands up, bound, firing; standing, crouched and lying.
  const words: [number, number, number][] = [];
  for (let raw = 0; raw <= WEAPON.cower + EMPTY_HANDS; raw++) for (const C of [0, stanceWord(1, false, 0, 0), stanceWord(2, false, 0, 0)]) words.push([gaitWord(20, 0.3), poseWord(1, 0, 0.2, ACTION.weapon, raw / 63), C]);
  for (const act of [ACTION.surrender, ACTION.cuffed, ACTION.fire, ACTION.reload, ACTION.dead]) words.push([gaitWord(0, 0), poseWord(2, 0, 0, act, 0.5), 0]);

  for (const lang of ['glsl', 'wgsl'] as const) {
    it(`${lang}: puts it away and moves it as the CPU does`, async () => {
      const { figureGlslVs, figureWgsl } = await import('../render/figureShaders');
      const { shaderFunctions } = await import('../render/shaderRun');
      const { personArticulate } = await import('./personRig');
      const src = lang === 'glsl' ? figureGlslVs() : figureWgsl();
      const out = [0, 0, 0];
      let worst = 0;
      expect(picks.length).toBe(6);
      // Per word, the shader's place of each picked vertex: all at one point where the item is put away.
      const shown = words.map(() => [Infinity, -Infinity]);
      for (const o of picks) {
        const art = [12, 16, 20].map((s) => Array.from(m.subarray(o + s, o + s + 4)));
        const call = shaderFunctions(src, lang, { aArt0: art[0], aArt1: art[1], aArt2: art[2], uSpinTime: 1.3, 'u.camera': [0, 0, 0, 1.3] });
        const p = Array.from(m.subarray(o, o + 3));
        words.forEach(([A, B, C], w) => {
          personArticulate(m, o, p[0], p[1], p[2], Math.fround(A), Math.fround(B), Math.fround(C), true, 1.3, out);
          const g = call('personPose', [p, [0, 1, 0]], A, B, C, ...(lang === 'glsl' ? [] : art)).slice(0, 3);
          worst = Math.max(worst, ...g.map((x, i) => Math.abs(x - out[i])));
          shown[w][0] = Math.min(shown[w][0], g[0] + g[1] + g[2]);
          shown[w][1] = Math.max(shown[w][1], g[0] + g[1] + g[2]);
        });
      }
      const away = words.map((_, w) => shown[w][1] - shown[w][0] < 1e-4);
      words.forEach(([, B], w) => {
        const q = poseParts(B);
        expect(away[w]).toBe(itemAway(q.action, Math.round(q.progress * 63)));
      });
      expect(away.filter(Boolean).length).toBeGreaterThan(10);
      expect(worst).toBeLessThan(2e-3);
    });
  }
});

describe('a held item in a T or A pose', () => {
  it('stays where it was put while the arms are lowered', () => {
    const t = holdItem(person(), rifle());
    const m = meshOf(t);
    const pv = t.fixed.length / 7 - t.held!;
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (let v = pv; v < t.fixed.length / 7; v++)
      for (let c = 0; c < 3; c++) {
        lo[c] = Math.min(lo[c], t.fixed[v * 7 + c]);
        hi[c] = Math.max(hi[c], t.fixed[v * 7 + c]);
      }
    // Cut where the body bends or not, every vertex of it where the item was put, and none of the arms there.
    let n = 0;
    for (let v = 0; v < m.count; v++) {
      const p = v * MESH_STRIDE;
      if (limbOf(m.data, p) !== LIMB.item) continue;
      n++;
      for (let c = 0; c < 3; c++) {
        expect(m.data[p + c]).toBeGreaterThanOrEqual(lo[c] - 1e-5);
        expect(m.data[p + c]).toBeLessThanOrEqual(hi[c] + 1e-5);
      }
    }
    expect(n).toBeGreaterThanOrEqual(t.held!);
  });
});

describe("a held item's own look and the other hand's place", () => {
  it('reads an atlas level: the texel at a packed place, the mean of its cells by alpha', () => {
    // A 4 x 2 atlas: a red cell (left half), a blue cell (right half) whose right column is clear.
    const px = new Uint8Array(4 * 2 * 4);
    for (let y = 0; y < 2; y++)
      for (let x = 0; x < 4; x++) {
        const o = (y * 4 + x) * 4;
        px.set(x < 2 ? [255, 0, 0, 255] : [0, 0, 255, x === 3 ? 0 : 255], o);
      }
    const cells = [
      { x: 0, y: 0, w: 2, h: 2 },
      { x: 2, y: 0, w: 2, h: 2 },
    ];
    const look = lookFromAtlas(px, 4, 2, 0, cells);
    expect(look.at(packSkinUv(cells[0], 0.5, 0.5, 4, 2))).toEqual([1, 0, 0]);
    expect(look.at(packSkinUv(cells[1], 0.1, 0.5, 4, 2))).toEqual([0, 0, 1]);
    expect(look.at(0)).toBeNull();
    // Four red texels, two blue ones (the clear ones lend nothing).
    expect(look.mean[0]).toBeCloseTo(4 / 6, 5);
    expect(look.mean[2]).toBeCloseTo(2 / 6, 5);
    // A level down: the same places, a quarter of the texels.
    const half = lookFromAtlas(new Uint8Array([255, 0, 0, 255, 0, 0, 255, 255]), 4, 2, 1, cells);
    expect(half.at(packSkinUv(cells[1], 0.5, 0.5, 4, 2))).toEqual([0, 0, 1]);
  });

  it("colours the item by its own atlas where its vertices have a place, its white parts by the atlas's mean", () => {
    const item = rifle();
    const n = item.fixed.length / 7;
    // The stock (white, the second block) placed in the atlas, the barrel (its own colour) not.
    item.fixedX = new Float32Array(n * 2);
    const uv = packSkinUv({ x: 0, y: 0, w: 4, h: 4 }, 0.5, 0.5, 4, 4);
    for (let v = n / 2; v < n; v++) item.fixedX[v * 2 + 1] = uv;
    const look: ItemLook = { at: (p) => (p === uv ? [0.4, 0.3, 0.2] : null), mean: [0.5, 0.5, 0.5] };
    const p = person();
    const held = holdItem(p, item, look);
    const pv = p.fixed.length / 7;
    const colour = (v: number) => Array.from(held.fixed.subarray((pv + v) * 7 + 3, (pv + v) * 7 + 6)).map((c) => +c.toFixed(3));
    expect(colour(0)).toEqual([0.1, 0.12, 0.1]);
    expect(colour(n - 1)).toEqual([0.4, 0.3, 0.2]);
    // White without a place: the atlas's mean, not the gunmetal of an item without a look.
    item.fixedX.fill(0);
    const plain = holdItem(p, item, look);
    expect(Array.from(plain.fixed.subarray((pv + n - 1) * 7 + 3, (pv + n - 1) * 7 + 6)).map((c) => +c.toFixed(3))).toEqual([0.5, 0.5, 0.5]);
    const none = holdItem(p, item);
    expect(Array.from(none.fixed.subarray((pv + n - 1) * 7 + 3, (pv + n - 1) * 7 + 6)).map((c) => +c.toFixed(3))).toEqual(ITEM_TONE.map((c) => +c.toFixed(3)));
  });

  it("gives the other hand's place: under a long gun's handguard, at a short one's grip, the model's own where it names one", () => {
    const long = supportOf({ min: [-0.4, -0.05, -0.03], max: [0.6, 0.1, 0.03] });
    expect(long.estimated).toBe(true);
    expect(long.at[0]).toBeGreaterThan(0.2);
    expect(long.at[0]).toBeLessThan(0.6);
    expect(long.at[1]).toBeLessThan(0.1);
    const pistol = { min: [-0.05, -0.1, -0.02], max: [0.15, 0.03, 0.02] } as Pick<Template, 'min' | 'max'>;
    expect(supportOf(pistol).at).toEqual(gripOf(pistol));
    expect(supportOf(pistol, [0.1, 0, 0])).toEqual({ at: [0.1, 0, 0], estimated: false });
  });

  it('puts the place on the figure that holds the item, where the item is, and on the item drawn beside', () => {
    const item = rifle();
    const p = person();
    const sp = supportOf(item).at;
    const g = gripOf(item);
    const hand = readyGrip(p.rig!, p.min[1])!;
    const want = [0, 1, 2].map((i) => sp[i] - g[i] + hand[i]);
    const held = holdItem(p, item);
    expect(held.supportEstimated).toBe(true);
    held.support!.forEach((x, i) => expect(x).toBeCloseTo(want[i], 5));
    itemFigure(p, item)!.support!.forEach((x, i) => expect(x).toBeCloseTo(want[i], 5));
    expect(p.support).toBeUndefined();
  });
});

