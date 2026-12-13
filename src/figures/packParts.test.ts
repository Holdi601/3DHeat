/**
 * The part-completeness check of pack models (`packParts.ts`) on synthetic files, and, with `PACK_PARTS=<model-packs
 * folder>`, over every unit of the local packs (never committed): a line per game, the units flagged, and with
 * `PACK_PARTS_OUT=<file.json>` every finding. Fails when a pack's file cannot be read.
 *
 *   PACK_PARTS=<levels>/model-packs PACK_PARTS_OUT=parts.json npx vitest run src/figures/packParts.test.ts
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { checkPackUnit, glbJson, type GltfJson, type PackEntry, type PartFinding } from './packParts';

/** A file of parts: each `[name, min, max, extras?]` a mesh under lod0 (and lod1 unless `coarse` names its own). */
function model(parts: [string, number[], number[], Record<string, unknown>?][], dm: [string, number[], number[], string, string?][] = [], coarse?: string[]): GltfJson {
  const nodes: GltfJson['nodes'] = [{ name: 'unit', children: [] }];
  const meshes: NonNullable<GltfJson['meshes']> = [];
  const accessors: NonNullable<GltfJson['accessors']> = [];
  const mesh = (min: number[], max: number[]) => {
    accessors.push({ min, max });
    meshes.push({ primitives: [{ attributes: { POSITION: accessors.length - 1 } }] });
    return meshes.length - 1;
  };
  const group = (name: string, list: { name: string; mesh: number; extras?: Record<string, unknown> }[]) => {
    nodes.push({ name, children: [] });
    const at = nodes.length - 1;
    nodes[0].children!.push(at);
    for (const p of list) {
      nodes.push(p);
      nodes[at].children!.push(nodes.length - 1);
    }
  };
  const lod0 = parts.map(([name, min, max, extras]) => ({ name, mesh: mesh(min, max), ...(extras ? { extras } : {}) }));
  group('lod0', lod0);
  group('lod1', lod0.filter((p) => !coarse || coarse.includes(p.name)));
  if (dm.length) group('dm', dm.map(([name, min, max, part, grp]) => ({ name: `dm:${name}`, mesh: mesh(min, max), extras: { part, ...(grp ? { group: grp } : {}) } })));
  return { nodes, meshes, accessors, scenes: [{ nodes: [0] }], scene: 0 };
}

const rules = (f: PartFinding[]) => f.map((x) => `${x.level}:${x.rule}`).sort();
const tank: PackEntry = { domain: 'ground', kind: 'tank', type: 'typeMediumTank', pivots: { turret: [0, 2, 0], gun: [1, 2, 0] } };
const turret = { joint: 'yaw', pivot: [0, 2, 0] };
const gun = { joint: 'pitch', pivot: [1, 2, 0], parent: 'turret' };

describe('pack model part check', () => {
  it('passes a whole tank', () => {
    const g = model(
      [
        ['hull', [-3, 0, -1.5], [3, 2, 1.5]],
        ['gear', [-3, 0, -1.6], [3, 1, 1.6]],
        ['turret', [-1, 2, -1], [1.5, 3, 1], turret],
        ['gun', [1, 2.3, -0.2], [6, 2.7, 0.2], gun],
      ],
      [
        ['body_front_dm', [-3, 0, -1.5], [3, 2, 1.5], 'hull'],
        ['turret_front_dm', [-1, 2, -1], [1.5, 3, 1], 'turret'],
        ['gun_barrel_dm', [1, 2.3, -0.2], [6, 2.7, 0.2], 'gun'],
      ],
    );
    expect(checkPackUnit(tank, g)).toEqual([]);
  });

  it('flags a turret and gun the game has and the model does not draw', () => {
    const g = model([['hull', [-3, 0, -1.5], [3, 3, 1.5]], ['gear', [-3, 0, -1.6], [3, 1, 1.6]]], [['turret_front_dm', [-1, 2, -1], [1.5, 3, 1], 'turret'], ['gun_barrel_dm', [1, 2.3, -0.2], [6, 2.7, 0.2], 'gun']]);
    expect(rules(checkPackUnit(tank, g))).toEqual(['missing:gun-missing', 'missing:smaller-than-damage-model', 'missing:turret-missing']);
  });

  it('flags broken joints and a moving part the coarse build lacks', () => {
    const g = model(
      [
        ['hull', [-3, 0, -1.5], [3, 2, 1.5]],
        ['gear', [-3, 0, -1.6], [3, 1, 1.6]],
        ['turret', [-1, 2, -1], [1.5, 3, 1], { joint: 'yaw' }],
        ['gun', [1, 2.3, -0.2], [6, 2.7, 0.2], { joint: 'pitch', pivot: [1, 2, 0], parent: 'turret.2' }],
      ],
      [],
      ['hull', 'gear', 'turret'],
    );
    expect(rules(checkPackUnit(tank, g))).toEqual(['check:lod-part-missing', 'missing:joint-broken', 'missing:joint-broken']);
  });

  it('wants a helicopter rotor and a propeller the damage model has', () => {
    const heli = model([['hull', [-6, 0, -1], [6, 3, 1]]]);
    expect(rules(checkPackUnit({ domain: 'heli', kind: 'heli-attack' }, heli))).toEqual(['missing:rotor-missing']);
    const oneRotor = model([['hull', [-6, 0, -1], [6, 3, 1]], ['rotor', [-7, 3, -7], [7, 3.2, 7], { spin: 'rotor', pivot: [0, 3, 0], axis: [0, 1, 0] }]]);
    expect(rules(checkPackUnit({ domain: 'heli', kind: 'heli-attack' }, oneRotor))).toEqual(['check:one-rotor']);
    const plane = model([['hull', [-5, 0, -5], [4, 2, 5]]], [['prop1_dm', [3.5, 0, -1], [4, 2, 1], 'hull']]);
    expect(rules(checkPackUnit({ domain: 'air', kind: 'aircraft', type: 'typeFighter' }, plane))).toEqual(['missing:prop-missing']);
  });

  it('asks for running gear apart on vehicles, not on guns, people or items', () => {
    const g = model([['hull', [-3, 0, -1.5], [3, 2, 1.5]]]);
    expect(rules(checkPackUnit({ domain: 'ground', kind: 'car' }, g))).toEqual(['check:gear-not-apart']);
    expect(checkPackUnit({ domain: 'ground', kind: 'emplacement' }, g)).toEqual([]);
    expect(checkPackUnit({ domain: 'person', kind: 'hero' }, g)).toEqual([]);
    expect(checkPackUnit({ domain: 'item', kind: 'weapon' }, g)).toEqual([]);
  });

  it('lets a ship\'s damage model reach under its drawn waterline, not past its bow', () => {
    const hull = (x: number) => model([['hull', [-50, 0, -8], [x, 15, 8]]], [['hull_dm', [-50, -6, -8], [50, 12, 8], 'hull']]);
    expect(checkPackUnit({ domain: 'sea', kind: 'ship' }, hull(50))).toEqual([]);
    expect(rules(checkPackUnit({ domain: 'sea', kind: 'ship' }, hull(30)))).toEqual(['missing:smaller-than-damage-model']);
  });

  it('flags a file without lod0 or without a hull', () => {
    expect(rules(checkPackUnit(tank, { nodes: [{ name: 'unit' }] }))).toEqual(['missing:no-lod0']);
    const g = model([['turret', [-1, 2, -1], [1.5, 3, 1], turret], ['gun', [1, 2.3, -0.2], [6, 2.7, 0.2], gun], ['gear', [-3, 0, -1.6], [3, 1, 1.6]]]);
    expect(rules(checkPackUnit(tank, g))).toEqual(['missing:no-hull']);
  });

  it('takes a body the game turns with the turret as the hull (the Strv 103 aims by turning it)', () => {
    const parts: [string, number[], number[], Record<string, unknown>?][] = [['turret', [-3, 0.4, -1.6], [3, 2, 1.6], { joint: 'yaw', pivot: [0, 0.5, 0] }], ['gun', [1, 1.5, -0.2], [6, 1.8, 0.2], gun], ['gear', [-3, 0, -1.6], [3, 1, 1.6]]];
    const sTank = model(parts, [['body_side_dm', [-3, 0.4, -1.6], [3, 2, 1.6], 'turret', 'hull'], ['gun_barrel_dm', [1, 1.5, -0.2], [6, 1.8, 0.2], 'gun', 'gun']]);
    expect(checkPackUnit(tank, sTank)).toEqual([]);
    // A turret's own plates on the turret do not make it a hull.
    const noHull = model(parts, [['turret_side_dm', [-3, 0.4, -1.6], [3, 2, 1.6], 'turret', 'turret']]);
    expect(rules(checkPackUnit(tank, noHull))).toEqual(['missing:no-hull']);
  });

  it('flags a rotor with no axis: the viewer draws it still', () => {
    const heli: PackEntry = { domain: 'heli', kind: 'heli-attack', type: 'heli-attack helicopter' };
    const g = (extras: Record<string, unknown>) => model([['hull', [-6, 0, -1], [3, 2, 1]], ['rotor', [-5, 2, -5], [5, 2.2, 5], extras], ['rotor.20', [-6.2, 0.5, -0.5], [-6, 1.5, 0.5], { joint: 'spin', pivot: [-6, 1, 0], axis: [0, 0, 1] }]]);
    expect(checkPackUnit(heli, g({ joint: 'spin', pivot: [0, 2, 0], axis: [0, 1, 0] }))).toEqual([]);
    expect(rules(checkPackUnit(heli, g({ joint: 'spin', pivot: [0, 2, 0] })))).toEqual(['missing:joint-broken']);
  });

  it('reads the JSON chunk of a binary glTF', () => {
    const json = new TextEncoder().encode(JSON.stringify({ nodes: [{ name: 'unit' }] }) + '  ');
    const b = new Uint8Array(20 + json.length);
    const v = new DataView(b.buffer);
    v.setUint32(0, 0x46546c67, true);
    v.setUint32(4, 2, true);
    v.setUint32(8, b.length, true);
    v.setUint32(12, json.length, true);
    v.setUint32(16, 0x4e4f534a, true);
    b.set(json, 20);
    expect(glbJson(b)?.nodes?.[0].name).toBe('unit');
    expect(glbJson(new Uint8Array(8))).toBeNull();
  });
});

const PACKS = process.env.PACK_PARTS ?? '';

describe.skipIf(!PACKS)('pack model part check over the local packs', () => {
  it('checks every unit', () => {
    const report: Record<string, { units: number; flagged: number; missing: number; rules: Record<string, number>; findings: Record<string, PartFinding[]> }> = {};
    let unreadable = 0;
    for (const game of readdirSync(PACKS).sort()) {
      const idx = `${PACKS}/${game}/model-pack.json`;
      if (!existsSync(idx)) continue;
      const units = (JSON.parse(readFileSync(idx, 'utf8')) as { units: Record<string, PackEntry & { file?: string }> }).units;
      const r = (report[game] = { units: 0, flagged: 0, missing: 0, rules: {} as Record<string, number>, findings: {} as Record<string, PartFinding[]> });
      const seen = new Set<string>();
      for (const [id, e] of Object.entries(units)) {
        if (!e.file || seen.has(e.file)) continue;
        seen.add(e.file);
        r.units++;
        const p = `${PACKS}/${game}/${e.file}`;
        let g: GltfJson | null = null;
        try {
          g = existsSync(p) ? glbJson(readFileSync(p)) : null;
        } catch {
          g = null;
        }
        const f = g ? checkPackUnit(e, g) : [{ rule: 'unreadable', level: 'missing' as const, detail: existsSync(p) ? 'not a glTF' : 'file not there' }];
        if (!g) unreadable++;
        if (!f.length) continue;
        r.findings[id] = f;
        r.flagged++;
        if (f.some((x) => x.level === 'missing')) r.missing++;
        for (const x of f) r.rules[`${x.level}:${x.rule}`] = (r.rules[`${x.level}:${x.rule}`] ?? 0) + 1;
      }
      console.log(`${game}: ${r.units} models, ${r.missing} with missing parts, ${r.flagged - r.missing} to check; ${Object.entries(r.rules).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ')}`);
    }
    if (process.env.PACK_PARTS_OUT) writeFileSync(process.env.PACK_PARTS_OUT, JSON.stringify(report, null, 1));
    expect(unreadable).toBe(0);
  }, 1_800_000);
});
