import { afterEach, describe, expect, it } from 'vitest';
import { catalogDevices } from '../figures/packIndexFiles';
import { installUnitCatalogs } from '../figures/unitcatalog';
import { AbilityFx, type FxView } from '../render/abilityFx';
import { FX_AIR, FX_FLOATS } from '../render/abilityFxShaders';
import type { AttributeColumn, Dataset } from '../state/types';
import { effectColumns } from './automap';
import { blastReader } from './blasts';
import { blastOf, effectDevice, groupsOff, saidRadius } from './effectDevices';
import { effectZones, effectZonesKnown, effectZonesSoon, firstZone, hasEffectZones, pulseAt } from './effectZones';

/** A row: time, person, place, and whatever columns it fills. */
type Row = { t: number; who?: string; at?: [number, number, number]; [column: string]: unknown };
function table(rows: Row[], more: Partial<Dataset> = {}): Dataset {
  rows = [...rows].sort((a, b) => a.t - b.t);
  const people = [...new Set(rows.map((r) => r.who ?? ''))];
  const names = [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((k) => !['t', 'who', 'at'].includes(k));
  const attrs = names.map((name): AttributeColumn => {
    const values = rows.map((r) => r[name]);
    if (values.some((v) => typeof v === 'number')) return { name, kind: 'number', data: Float32Array.from(values, (v) => (typeof v === 'number' ? v : NaN)) } as AttributeColumn;
    const categories = [...new Set(values.map((v) => (v as string) ?? ''))];
    return { name, kind: 'category', categories, data: Uint32Array.from(values, (v) => categories.indexOf((v as string) ?? '')) } as AttributeColumn;
  });
  const axis = (i: number) => Float32Array.from(rows, (r) => r.at?.[i] ?? 0);
  return { id: 'made', name: 'made', count: rows.length, px: axis(0), py: axis(1), pz: axis(2), time: Float32Array.from(rows, (r) => r.t), personId: Uint32Array.from(rows, (r) => people.indexOf(r.who ?? '')), personLabels: people, attrs, ...more } as unknown as Dataset;
}
const game = (id: string) => ({ axes: { game: id, scale: 1 } }) as unknown as Partial<Dataset>;
const catalogue = (id: string, items: Record<string, unknown>[]) => installUnitCatalogs({ version: 1, games: [{ game: id, items: [], devices: catalogDevices(items) ?? undefined }] });
afterEach(() => void installUnitCatalogs(null));

const POLICE = [
  { id: 'Grenade_Bright_V2', name: 'Bright', effect: { kind: 'flash', what: ['blind', 'stun'], radius: 10, inner: 2, walls: 0.2 } },
  { id: 'Grenade_ManyBang', name: 'Many-Bang', effect: { kind: 'flash', what: ['blind'], radius: 5, inner: 1, times: 9, every: 0.2, seconds: 1.8 } },
  { id: 'Grenade_Cloud', name: 'Cloud', effect: { kind: 'gas', what: ['gas'], radius: 7, seconds: 20 } },
  { id: 'Projectile_Pepperball', name: 'Pepperball' },
];

describe('how far a device reaches', () => {
  it('is what the game\'s files say, by id and by name; Arma\'s ammunition four times its range, its magazines too', () => {
    catalogue('arma3', [{ id: 'G_40', name: 'G_40', kind: 'ammo', class: 'grenade', indirectHit: 8, indirectHitRange: 1.5 }, { id: '1Rnd', name: '40 mm Round', kind: 'magazine', ammo: 'G_40' }, { id: 'B', name: 'B', kind: 'ammo', indirectHit: 0, indirectHitRange: 0 }]);
    expect(effectDevice('arma3', ['40 mm round'])).toMatchObject({ kind: 'he', name: '40 mm Round', radius: 6, inner: 1.5, source: 'game', does: ['damage'] });
    expect(effectDevice('arma3', ['B'])).toBeNull();
    // Another game's catalogue is not asked.
    expect(effectDevice('squad', ['40 mm round'])).toBeNull();
  });

  it('a gadget\'s own circle in its catalogue does as well (Rainbow Six)', () => {
    installUnitCatalogs({ version: 1, games: [{ game: 'r6siege', items: [{ id: 'puff', name: 'Puff Pot', kind: 'ability', area: { shape: 'circle', at: 'point', radius: 4, inner: 2.5, what: 'smoke' } }, { id: 'wall', name: 'Wall', kind: 'ability', area: { shape: 'wall', at: 'point', width: 1 } }] }] });
    expect(effectDevice('r6siege', ['Puff Pot'])).toMatchObject({ kind: 'smoke', radius: 4, inner: 2.5, does: ['hide'] });
    expect(effectDevice('r6siege', ['Wall'])).toBeNull();
    // Its recordings call the game by another id.
    expect(effectDevice('r6', ['Puff Pot'])).toMatchObject({ radius: 4, source: 'game' });
  });

  it('else what is published, else of the real weapon, else worked out from the filling, and each says which', () => {
    expect(effectDevice('cs2', ['High Explosive Grenade'])).toMatchObject({ radius: 8.9, source: 'published' });
    expect(effectDevice('arma-reforger', ['Grenade_M67'])).toMatchObject({ radius: 15, inner: 5, source: 'real' });
    const shell = effectDevice('warthunder', [], 'HE', 122)!;
    expect(shell).toMatchObject({ kind: 'shell', source: 'estimate', mm: 122, name: '' });
    expect(shell.radius).toBeCloseTo(4.4 * Math.cbrt(1.6e-6 * 122 ** 3), 5);
    // A shaped charge has half of it, a bomb is known by its name.
    expect(effectDevice('warthunder', [], 'HEAT', 122)!.radius).toBeLessThan(shell.radius);
    expect(effectDevice('dcs', ['Mk-82'])).toMatchObject({ kind: 'bomb', name: 'Mk-82', ...blastOf(87) });
    // A missile's from its warhead; one nobody lists has a name and no size.
    expect(effectDevice('dcs', ['P_73', 'missile'])).toMatchObject({ kind: 'rocket', name: 'P 73', source: 'estimate', ...blastOf(0.4 * 7.4) });
    expect(effectDevice('dcs', ['XY_9', 'missile'])).toMatchObject({ name: 'XY 9', radius: 0, source: 'unknown' });
    expect(effectDevice('squad', ['BP_Hydra_Small_Single_Right'])).toMatchObject({ kind: 'rocket', name: 'Hydra Small', source: 'estimate' });
  });

  it('nobody knows: no size, never a made up one; a solid shot, a torpedo, a rifle are none at all', () => {
    expect(effectDevice('cs2', ['Flashbang'])).toMatchObject({ kind: 'flash', radius: 0, source: 'unknown' });
    expect(effectDevice('warthunder', [], 'APHEBC', 122)).toBeNull();
    expect(effectDevice('warthunder', [], '', 122)).toBeNull();
    expect(effectDevice('warthunder', [], 'explosive', 122)).toBeNull();
    expect(effectDevice('wows', [], 'torpedo', 533)).toBeNull();
    expect(effectDevice('readyornot', ['Primary_AKM'])).toBeNull();
    expect(effectDevice('wows', ['bomb'], '', 40)).toMatchObject({ radius: 0 });
  });

  it('the recording\'s own radius goes before all', () => {
    expect(saidRadius(effectDevice('cs2', ['Smoke Grenade'])!, 5, 12)).toMatchObject({ radius: 5, seconds: 12, source: 'recording' });
  });
});

describe('where it went off', () => {
  const POSITIONS: Row[] = [0, 1, 2, 3].map((t) => ({ t, who: 'Suspect 1', at: [3, 0, 0], event: 'position' }));

  it('a flashbang: its way from the hand, its rings, and whom the recording says it caught', () => {
    catalogue('readyornot', POLICE);
    const flash = { who: 'SWAT 1', object: 'Grenade_Bright_V2' };
    const d = table([
      ...POSITIONS,
      { t: 1, at: [-8, 1, 0], event: 'grenade', ...flash }, { t: 1.4, at: [-4, 2, 0], event: 'flight', ...flash }, { t: 1.8, at: [-1, 1, 0], event: 'flight', ...flash }, { t: 2, at: [0, 0, 0], event: 'detonation', ...flash },
      { t: 2, who: 'Suspect 1', at: [3, 0, 0], event: 'hit', weapon: 'Grenade_Bright_V2' }, { t: 2.03, who: 'Suspect 1', at: [3, 0, 0], event: 'stunned' },
      // Too far off, too late, and hurt by something else.
      { t: 2.03, who: 'Suspect 2', at: [30, 0, 0], event: 'stunned' }, { t: 9, who: 'Suspect 3', at: [2, 0, 0], event: 'stunned' }, { t: 2.1, who: 'Suspect 4', at: [2, 0, 0], event: 'hit', weapon: 'Primary_AKM' }, { t: 2.1, who: 'Suspect 5', at: [2, 0, 0], event: 'hit' },
    ], game('readyornot'));
    expect(hasEffectZones(d)).toBe(true);
    const [z, ...more] = effectZones(d).list;
    expect(more).toEqual([]);
    expect(z).toMatchObject({ radius: 10, inner: 2, count: 1, person: d.personLabels.indexOf('SWAT 1'), t: 2 });
    expect([...z.path!].filter((_, i) => i % 4 === 1)).toEqual([-8, -4, -1, 0]);
    expect(z.caught.map((c) => [d.personLabels[c.person], c.does])).toEqual([['Suspect 1', ['blind', 'stun']]]);
  });

  it('only the throw is known: no straight line through the walls; a shot that is there at once has one', () => {
    catalogue('readyornot', POLICE);
    const flash = { who: 'SWAT 1', object: 'Grenade_Bright_V2' };
    const from = (t: number) => effectZones(table([...POSITIONS, { t, at: [-8, 1, 0], event: 'grenade', ...flash }, { t: 3, at: [0, 0, 0], event: 'detonation', ...flash }], game('readyornot'))).list[0];
    expect(from(1.8).path).toBeNull();
    expect(from(2.9).path).toHaveLength(8);
  });
  it('a device that goes off nine times is one, and moves with its last bang; a burst of balls is one with their number', () => {
    catalogue('readyornot', POLICE);
    const d = table([
      ...POSITIONS,
      ...Array.from({ length: 9 }, (_, i): Row => ({ t: 2 + 0.2 * i, who: 'SWAT 1', at: [0, -0.3 * i, 0], event: 'detonation', object: 'Grenade_ManyBang' })),
      ...[0, 0.1, 0.2].map((x): Row => ({ t: 5 + x, who: 'SWAT 2', at: [9 + x, 1, 0], event: 'detonation', object: 'Projectile_Pepperball' })),
      { t: 5.1, who: 'SWAT 2', at: [30, 1, 0], event: 'detonation', object: 'Projectile_Pepperball' },
    ], game('readyornot'));
    const { list } = effectZones(d);
    expect(list.map((z) => [z.device.name, z.count, z.pulses.length])).toEqual([['Many-Bang', 1, 9], ['Pepperball', 3, 3], ['Pepperball', 1, 1]]);
    expect(pulseAt(list[0], 2.5).y).toBeCloseTo(-0.6);
    // No file says how large a ball's puff is: no ring.
    expect(list[1].radius).toBe(0);
  });

  it('gas stands as long as the files say, and a search from its end still finds it', () => {
    catalogue('readyornot', POLICE);
    const d = table([...POSITIONS, { t: 2, who: 'SWAT 1', event: 'detonation', object: 'Grenade_Cloud' }, { t: 15, who: 'Suspect 9', at: [2, 0, 0], event: 'hit', weapon: 'Grenade_Cloud' }, { t: 40, who: 'Suspect 1', event: 'position' }], game('readyornot'));
    const z = effectZones(d);
    expect(z.list[0]).toMatchObject({ until: 22, ends: 22 });
    expect(z.list[0].caught).toMatchObject([{ t: 15, does: ['gas'] }]);
    expect(firstZone(z, 21)).toBe(0);
    expect(firstZone(z, 60)).toBe(1);
  });

  it('Counter-Strike: a smoke until its own end, a fire\'s way by who threw it, the blinded by how long they are blind', () => {
    const inch = (m: number) => m / 0.0254;
    const d = table([
      { t: 1, who: 'A', at: [inch(-9), 0, 0], event: 'grenade', weapon: 'Molotov', entity: 7 }, { t: 1.5, who: 'A', at: [inch(-3), 0, 0], event: 'grenade', weapon: 'Molotov', entity: 7 }, { t: 1.6, who: 'A', event: 'molotov', weapon: 'Molotov', entity: 8 },
      { t: 3, who: 'A', event: 'smoke', weapon: 'Smoke Grenade', entity: 9 }, { t: 3.2, who: 'A', at: [inch(20), 0, 0], event: 'smokegrenade_expired' }, { t: 12, who: 'A', event: 'smokegrenade_expired' },
      { t: 20, who: 'B', event: 'flash', weapon: 'Flashbang', entity: 10 }, { t: 19.9, who: 'C', at: [inch(4), 0, 0], event: 'position', flash: 0 }, { t: 20.05, who: 'C', at: [inch(4), 0, 0], event: 'position', flash: 2.5 }, { t: 20.1, who: 'C', at: [inch(4), 0, 0], event: 'position', flash: 2.5 },
    ], { ...game('cs2'), entitySize: 32 });
    const [fire, smoke, flash] = effectZones(d).list;
    expect(fire.path![0]).toBe(1);
    expect(fire.radius).toBeCloseTo(inch(3.8));
    expect(smoke.ends).toBe(12);
    expect(flash.radius).toBe(0);
    expect(flash.caught).toMatchObject([{ person: d.personLabels.indexOf('C'), does: ['blind'] }]);
    expect(effectColumns(['entity', 'flash', 'flashAlpha', 'x'])).toEqual(['entity', 'flash']);
    expect(effectColumns(['entity', 'x'])).toEqual([]);
  });

  it('a bomb that is a track of its own bursts at its last row; one match of many only', () => {
    const d = table([
      ...[0, 1, 2].map((t): Row => ({ t, who: 'Mk-82', at: [100 * t, 500 - 250 * t, 0], Type: 'Weapon+Bomb', match: 'one' })), { t: 0, who: 'Jet', at: [0, 600, 0], Type: 'Air+FixedWing', match: 'one' },
      ...[0, 1].map((t): Row => ({ t, who: 'Mk-84', at: [0, 100 - 100 * t, 0], Type: 'Weapon+Bomb', match: 'two' })), { t: 9, who: 'Jet 2', Type: 'Air+FixedWing', match: 'two' },
    ], game('dcs'));
    const { list } = effectZones(d);
    expect(list.map((z) => [z.device.name, z.t, z.pulses[0].y, z.path!.length / 4])).toEqual([['Mk-84', 1, 0, 2], ['Mk-82', 2, 0, 3]]);
    expect(list[1].radius).toBeCloseTo(blastOf(87).radius);
    expect(effectZones(d, 1).list.map((z) => z.device.name)).toHaveLength(1);
    expect([0, 1].flatMap((m) => effectZones(d, m).list.map((z) => z.device.name)).sort()).toEqual(['Mk-82', 'Mk-84']);
  });

  it('a missile bursts where its row says it hit, and its row says whom; one that missed nowhere', () => {
    const fly = (who: string, t: number, x: number, more = {}): Row => ({ t, who, at: [x, 500, 0], Type: 'Weapon+Missile', Name: 'P_73', event: '', Shooter: 'Jet 1', Target: '', match: 'one', ...more });
    const d = table([
      { t: 0, who: 'Jet 1', at: [0, 500, 0], Type: 'Air', match: 'one' }, { t: 0, who: 'Jet 2', at: [900, 500, 0], Type: 'Air', match: 'one' },
      fly('M1', 1, 0), fly('M1', 2, 500), fly('M1', 3, 895, { event: 'hit', Target: 'Jet 2' }), fly('M2', 1, 0), fly('M2', 4, 3000),
      { t: 4, who: 'Jet 2', at: [900, 400, 0], Type: 'Air', event: 'death', match: 'one' },
    ], game('dcs'));
    const [z, ...more] = effectZones(d).list;
    expect(more).toEqual([]);
    expect(z).toMatchObject({ t: 3, person: d.personLabels.indexOf('Jet 1'), caught: [{ person: d.personLabels.indexOf('Jet 2'), does: ['damage', 'kill'] }] });
    expect(z.pulses[0].x).toBe(895);
    expect(z.path!.length / 4).toBe(3);
  });

  it('Rainbow Six: the thing that went off, not what its player brought along; the hole in the level is not its reach', () => {
    installUnitCatalogs({ version: 1, games: [{ game: 'r6siege', items: [{ id: 'f', name: 'Nade', kind: 'ability', area: { shape: 'circle', at: 'point', radius: 3.5, what: 'damage' } }, { id: 'v', name: 'Pot', kind: 'ability', area: { shape: 'circle', at: 'point', radius: 2, what: 'damage' } }] }] });
    const d = table([
      { t: 1, who: 'A', event: 'effect_start', item: 'Nade', gadget: 'Shield', detail: '{"effect": "frag", "radius": 0.6}' },
      // What the files give is the pot's own crack, not the fire it leaves.
      { t: 9, who: 'A', event: 'effect_start', item: 'Pot', gadget: 'Shield', detail: '{"effect": "fire"}' },
    ], game('r6'));
    expect(effectZones(d).list.map((z) => [z.device.name, z.device.kind, z.radius, z.device.source])).toEqual([['Nade', 'he', 3.5, 'game'], ['Pot', 'fire', 0, 'unknown']]);
  });

  it('a shell names whom it hit, not who was nearest; a howitzer\'s "m67" is no grenade (War Thunder)', () => {
    const shell = (t: number, more: object): Row => ({ t, who: 'Gun', event: 'impact', ammoType: 'HEAT', ammoName: '105mm_m67', calibre: 105, ...more });
    const d = table([{ t: 0, who: 'Tank', at: [1, 0, 0], event: 'position' }, shell(1, { other: 'Tank', targetHow: 'hit' }), shell(9, { at: [60, 0, 0], other: 'Tank', targetHow: 'nearest' })], game('warthunder'));
    const [a, b] = effectZones(d).list;
    expect(a).toMatchObject({ device: { kind: 'shell', source: 'estimate', mm: 105 }, caught: [{ person: d.personLabels.indexOf('Tank'), does: ['damage'] }] });
    expect(a.radius).toBeLessThan(6);
    expect(b.caught).toEqual([]);
  });

  it('a helicopter\'s rockets have the switch, its gun\'s bullets alone do not (Squad)', () => {
    const hit = (weapon: string) => table([{ t: 1, who: 'Pilot', event: 'impact', weapon }], game('squad'));
    expect(hasEffectZones(hit('BP_Hydra_Small_Right'))).toBe(true);
    expect(hasEffectZones(hit('BP_M134_Dual'))).toBe(false);
    expect(effectZones(hit('BP_M134_Dual')).list).toEqual([]);
  });

  it('is worked out once for what is asked, and again when a catalogue comes', () => {
    const d = table([...POSITIONS, { t: 2, who: 'SWAT 1', event: 'detonation', object: 'Grenade_Bright_V2' }], game('readyornot'));
    expect(effectZonesKnown(d)).toBeNull();
    const a = effectZonesSoon(d, -1)!;
    expect(a.list[0].radius).toBe(0);
    expect(effectZonesSoon(d, -1)).toBe(a);
    catalogue('readyornot', POLICE);
    expect(effectZonesSoon(d, -1)!.list[0].radius).toBe(10);
  });

  it('rifle fire alone has no switch', () => {
    expect(hasEffectZones(table([{ t: 0, who: 'A', event: 'impact', weapon: 'M4' }]))).toBe(false);
  });

  it('the burst itself looks like what went off, no longer a fireball for everything', () => {
    const d = table(['Grenade_Flashbang_V2', 'Projectile_Pepperball', 'Grenade_CSGas_V2', 'Device_C2_Placed', 'Grenade_Smoke_V2', 'Grenade_Frag'].map((object, t): Row => ({ t, who: 'A', event: 'detonation', object })));
    const blast = blastReader(d);
    expect([0, 1, 2, 3, 4, 5].map((r) => blast(r, 'detonation')!.look)).toEqual(['stun', 'gas', 'gas', 'fire', 'smoke', 'fire']);
    expect(blast(1, 'detonation')!.r).toBeLessThan(0.5);
  });
});

describe('its picture', () => {
  const zones = () => {
    catalogue('readyornot', POLICE);
    return effectZones(table([
      { t: 1, who: 'SWAT 1', at: [-8, 1, 0], event: 'grenade', object: 'Grenade_Bright_V2' }, { t: 1.4, who: 'SWAT 1', at: [-4, 2, 0], event: 'flight', object: 'Grenade_Bright_V2' }, { t: 2, who: 'SWAT 1', event: 'detonation', object: 'Grenade_Bright_V2' }, { t: 2, who: 'Suspect 1', at: [3, 0, 0], event: 'stunned' },
      { t: 50, who: 'SWAT 1', event: 'detonation', object: 'Projectile_Pepperball' },
    ], game('readyornot')));
  };
  const view = (t: number, more: Partial<FxView> = {}): FxView => ({
    t, shown: [], doings: null, metre: 1, scale: 1, eye: [0, 20, 30], dpr: 1, body: () => 1, now: () => [3, 0, 0], aimed: () => null, then: () => [0, 0, 0], person: () => -1, match: () => 0, colour: () => null, side: () => [1, 1, 1], says: () => null, mine: () => true,
    ranges: 'off', followed: null, rings: true, targets: true, effects: true, zones: zones(), ...more,
  });
  const draw = (t: number, more: Partial<FxView> = {}) => {
    const f = new AbilityFx().build(view(t, more));
    const rows = (v: Float32Array, n: number) => Array.from({ length: n }, (_, i) => [...v.subarray(i * FX_FLOATS, (i + 1) * FX_FLOATS)]);
    if (f) expect([...f.ground.subarray(0, f.groundCount * FX_FLOATS), ...f.air.subarray(0, f.airCount * FX_FLOATS)].every(Number.isFinite)).toBe(true);
    return { ground: f ? rows(f.ground, f.groundCount) : [], air: f ? rows(f.air, f.airCount) : [] };
  };

  it('the ring at its true size, the inner one, one round whom it caught, a dome over it', () => {
    const { ground, air } = draw(2.3);
    expect(ground.map((g) => Math.round(g[7] * 100) / 100)).toEqual([10, 2, 0.55, 0.71].slice(0, ground.length));
    expect(ground).toHaveLength(3);
    expect(Math.max(...air.filter((a) => a[3] === FX_AIR.beam).map((a) => a[1]))).toBeCloseTo(10, 1);
  });

  it('on its way the flight alone; afterwards nothing; of a match not shown or a kind switched off nothing', () => {
    expect(draw(1.5).ground).toEqual([]);
    expect(draw(1.5).air.length).toBeGreaterThan(1);
    expect(draw(0.5)).toEqual({ ground: [], air: [] });
    expect(draw(9)).toEqual({ ground: [], air: [] });
    expect(draw(2.3, { mineZone: () => false })).toEqual({ ground: [], air: [] });
    expect(draw(2.3, { zonesOff: groupsOff(['stun']) })).toEqual({ ground: [], air: [] });
  });

  it('the same at the same moment, whatever was drawn before', () => {
    const fx = new AbilityFx();
    const v = view(2.3);
    const at = () => { const f = fx.build({ ...v })!; return [...f.ground.subarray(0, f.groundCount * FX_FLOATS)]; };
    const first = at();
    fx.build({ ...v, t: 3.5 });
    expect(at()).toEqual(first);
  });

  it('a size nobody knows draws no ring', () => {
    expect(draw(50.1)).toEqual({ ground: [], air: [] });
  });

  it('a speck far away is left out', () => {
    expect(draw(2.3, { eye: [0, 0, 90000], now: () => null }).ground).toEqual([]);
  });
});
