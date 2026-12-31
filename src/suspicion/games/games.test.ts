/**
 * The per-game suspicion modules on synthetic matches: each check finds the
 * moment it is made for, and stays quiet on the same match played fairly.
 */

import { describe, expect, it } from 'vitest';
import { makeKit } from '../kit';
import type { Columns, TextColumn } from './common/columns';
import { groundOf, type Grid } from './common/terrain';
import { firstPlate } from './warthunder/armour';
import { flightTime, penetrationAt, speedAt, wtGameData } from './warthunder/gamedata';
import { isBotId, wtMatchOf } from './warthunder/load';
import { WT_SIGNALS, fastestTurn } from './warthunder/signals';
import { acmiMatchOf, ACMI_SIGNALS, kinematics, missileSpecs, specOf, uneven } from './acmi';
import { dotaMatchOf, DOTA_SIGNALS } from './dota';
import { valMatchOf, VAL_SIGNALS } from './valorant';
import { tableMatch } from './common/table';

/** Columns from rows of plain values: numbers become number columns, the rest text. */
function columns(rows: Record<string, number | string | boolean | undefined>[]): Columns {
  const n = rows.length;
  const names = new Set(rows.flatMap((r) => Object.keys(r)));
  const num = new Map<string, Float64Array>();
  const text = new Map<string, TextColumn>();
  for (const k of names) {
    const vals = rows.map((r) => r[k]);
    if (vals.every((v) => v === undefined || typeof v === 'number' || typeof v === 'boolean')) {
      num.set(k, Float64Array.from(vals, (v) => (v === undefined ? NaN : Number(v))));
    } else {
      const labels = [''];
      const codes = new Int32Array(n);
      vals.forEach((v, i) => {
        const s = v === undefined ? '' : String(v);
        let c = labels.indexOf(s);
        if (c < 0) c = labels.push(s) - 1;
        codes[i] = c;
      });
      text.set(k, { codes, labels });
    }
  }
  return { n, num, text };
}

const SHELL = { name: 'test_apfsds', ammoType: 'APFSDS', speed: 1600, mass: 4, caliber: 120, ballisticCaliber: 30, Cx: 0.3, maxDistance: 4000, armorPower: [[10, 500], [2000, 450], [4000, 400]] as [number, number][] };
const CATALOGUE = {
  version: 1,
  weapons: [{ id: 'gun', cls: 'gun', name: 'Test gun', range: [0, 3000, 4000], labels: ['test_gun'], detail: { shells: [SHELL] } }],
  units: [{ names: ['test_tank'], weapons: ['gun'], mainGun: { shotFreq: 0.125, speedYaw: 20, reloadMultMin: 1 } }],
};

describe('War Thunder game data', () => {
  it('reads penetration from the table, flight by the drag model', () => {
    const d = wtGameData(CATALOGUE)!;
    const s = d.shells.get('test_apfsds')!;
    expect(penetrationAt(s, 1000)).toBeCloseTo(475, 0);
    expect(speedAt(s, 1000)).toBeLessThan(1600);
    expect(flightTime(s, 2000)).toBeGreaterThan(2000 / 1600);
    expect(d.guns.get('test_tank')?.shotFreq).toBe(0.125);
  });

  it('works out de Marre where a shell has no table', () => {
    const p = penetrationAt({ name: 'apcbc', ammoType: 'APCBC', speed: 887, mass: 15.88, caliber: 100, Cx: 0.4, demarre: { k: 1, speed: 1.43, mass: 0.71, caliber: 1.07 } }, 10);
    expect(p).toBeGreaterThan(200);
    expect(p).toBeLessThan(260);
  });
});

describe('armour along the way in', () => {
  // A plate 1 m square standing across +x at x = 1.
  const plate = { name: 'hull_front', part: 'hull', mm: 100, cls: 'RHA_tank', pos: Float32Array.from([1, -0.5, -0.5, 1, 0.5, -0.5, 1, 0.5, 0.5, 1, -0.5, 0.5]), idx: Uint16Array.from([0, 1, 2, 0, 2, 3]) };
  it('square on: the plate', () => {
    const h = firstPlate([plate], [0, 0, 0], [1, 0, 0], 5)!;
    expect(h.los).toBeCloseTo(100, 3);
    expect(h.t).toBeCloseTo(1, 3);
  });
  it('at 60 degrees: twice the plate', () => {
    const d: [number, number, number] = [Math.cos(Math.PI / 3), Math.sin(Math.PI / 3), 0];
    const h = firstPlate([plate], [1 - d[0], -d[1], 0], d, 5)!;
    expect(h.los).toBeCloseTo(200, 0);
  });
});

/** Flat ground with a ridge 20 m high across x = 500 (y any). */
function ridge(): Grid {
  const cell = 10, nx = 101, ny = 101;
  const h = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) h[j * nx + i] = Math.abs(i * cell - 500) < 30 ? 20 : 0;
  return { minX: 0, minY: -500, cell, nx, ny, h };
}

describe('ground line of sight', () => {
  it('a ridge hides what is behind it', () => {
    const g = groundOf([ridge()]);
    expect(g.blocks(100, 0, 2, 900, 0, 2)).toBe(true);
    expect(g.blocks(100, 0, 2, 400, 0, 2)).toBe(false);
  });
});

/**
 * Two tanks: A (team 1) at x = 100, B (team 2) behind the ridge at x = 900 driving along y. `follow`: A's gun turns
 * with B the whole time. Rows in the converter's columns (game axes: x east, y up, z north).
 */
function wtRows(follow: boolean, extra: Record<string, number | string | boolean | undefined>[] = []) {
  const rows: Record<string, number | string | boolean | undefined>[] = [];
  for (let k = 0; k <= 400; k++) {
    const t = k * 0.04 * 2.5; // every 0.1 s for 40 s
    const bz = -100 + t * 8;
    const bearing = (Math.atan2(900 - 100, bz - 0) * 180) / Math.PI; // compass from A to B
    const common = { event: 'position', isPlayer: true, ai: false, kind: 'tank', Vehicle: 'test_tank', difficulty: 'RB', gameMode: 'ground', alive: 1, time: t };
    rows.push({ ...common, player: 'A', userId: '1', team: '1', life: '1#1', x: 100, y: 0, z: 0, heading: 90, turretYaw: follow ? bearing - 90 : 0, turretYawRaw: follow ? bearing - 90 : 0, gunPitch: 0, viewYaw: follow ? bearing : 0, viewPitch: 0 });
    rows.push({ ...common, player: 'B', userId: '2', team: '2', life: '2#1', x: 900, y: 0, z: bz, heading: 0, turretYaw: 0, turretYawRaw: 0, gunPitch: 0, viewYaw: 0, viewPitch: 0 });
  }
  return columns([...rows, ...extra]);
}

describe('War Thunder signals', () => {
  it("tells the game's own players by their account number", () => {
    expect(isBotId('18446744073709551300')).toBe(true);
    expect(isBotId('-12')).toBe(true);
    expect(isBotId('123456789')).toBe(false);
    expect(isBotId('')).toBe(false);
  });
  const data = wtGameData(CATALOGUE);
  const run = (id: string, c: Columns, ground = groundOf([ridge()])) => {
    const wt = wtMatchOf(c, 'synthetic', data, ground, []);
    const s = WT_SIGNALS.find((x) => x.id === id)!;
    return s.observe(wt.input, makeKit(wt.input));
  };

  it('the gun following an enemy behind a hill nobody saw', () => {
    const fair = run('wt.turret', wtRows(false));
    const helped = run('wt.turret', wtRows(true));
    expect(fair.length).toBe(0);
    expect(helped.length).toBeGreaterThan(0);
    expect(Math.max(...helped.map((o) => o.value))).toBeGreaterThan(5);
  });

  it('a hit from farther than the round flies, a round faster than its drag allows', () => {
    const shot = { event: 'shot', time: 20, player: 'A', userId: '1', team: '1', life: '1#1', kind: 'tank', Vehicle: 'test_tank', isPlayer: true, x: 0, y: 0, z: 0, targetX: 5000, targetY: 0, targetZ: 0, otherLife: '2#1', hitOutcome: 'penetration', ammoName: 'test_apfsds', ammoType: 'APFSDS', ammoSource: 'recorded', ammoConfidence: 1, ammoSpeedError: 0.3, calibre: 120 };
    const reach = run('wt.reach', wtRows(false, [shot]));
    expect(reach.length).toBe(1);
    expect(reach[0].p).toBeLessThan(0.01);
    const shell = run('wt.shell', wtRows(false, [shot]));
    expect(shell[0].value).toBeCloseTo(0.3, 5);
  });

  it('two main-gun shots closer than the best crew loads', () => {
    const gs = (t: number) => ({ event: 'gun_shot', time: t, player: 'A', userId: '1', team: '1', life: '1#1', kind: 'tank', Vehicle: 'test_tank', isPlayer: true, x: 100, y: 0, z: 0 });
    // Base reload 8 s, best crew 6.2 s: 3 s apart is too fast, 7 s is fine.
    expect(run('wt.reload', wtRows(false, [gs(5), gs(8)])).length).toBe(1);
    expect(run('wt.reload', wtRows(false, [gs(5), gs(12)])).length).toBe(0);
  });

  it("turret speed counts only while the hull keeps its heading", () => {
    const wt = wtMatchOf(wtRows(true), 'synthetic', data, null, []);
    const a = wt.lives.find((l) => l.life === '1#1')!;
    expect(fastestTurn(a).rate).toBeGreaterThan(0);
    expect(fastestTurn(a).rate).toBeLessThan(10);
  });
});

describe('Tacview (DCS, IL-2)', () => {
  const specs = missileSpecs({ weapons: [{ cls: 'aam', name: 'AIM-120C', labels: ['AIM_120C'], detail: { machMax: 4, gLimit: 30, rangeMax: 60000 } }] });

  it('finds a missile by its recorded name', () => {
    expect(specOf(specs, 'AIM_120C')?.name).toBe('AIM-120C');
    expect(specOf(specs, 'AIM_120C5')?.name).toBe('AIM-120C');
  });

  function acmi(missileSpeed: number, end: Record<string, number>[] = []) {
    const rows: Record<string, number | string | undefined>[] = [];
    for (let k = 0; k <= 200; k++) {
      const t = 1e9 + k * 0.25;
      rows.push({ Time: t, X: k * 0.25 * 250, Y: 0, Altitude: 8000, Heading: 90, Pitch: 0, Object: 'jet', Type: 'Air+FixedWing', Name: 'F-16C_50', Pilot: 'A', Coalition: 'Allies', Actor: 'player' });
      rows.push({ Time: t, X: 0, Y: 50000, Altitude: 8000, Heading: 270, Pitch: 0, Object: 'jet2', Type: 'Air+FixedWing', Name: 'MiG-29S', Pilot: 'B', Coalition: 'Enemies', Actor: 'player' });
      if (k >= 40 && k <= 120) rows.push({ Time: t, X: (k - 40) * 0.25 * missileSpeed, Y: 0, Altitude: 8000, Heading: 90, Pitch: 0, Object: 'm1', Type: 'Weapon+Missile', Name: 'AIM_120C', Launcher: 'jet', Coalition: 'Allies' });
    }
    for (const e of end) rows.push({ Time: 1e9 + 30, Y: 0, Altitude: 8000, Heading: 90, Pitch: 0, Object: 'm1', Type: 'Weapon+Missile', Name: 'AIM_120C', Launcher: 'jet', Coalition: 'Allies', X: 0, ...e });
    const am = acmiMatchOf(columns(rows), 'synthetic', specs, 'dcs');
    const s = ACMI_SIGNALS.find((x) => x.id === 'acmi.missileSpeed')!;
    return s.observe(am.input, makeKit(am.input));
  }

  it('a missile far past its top Mach is the launcher\'s moment', () => {
    expect(acmi(1000).length).toBe(0);
    const o = acmi(3200);
    expect(o.length).toBe(1);
    expect(o[0].p).toBeLessThan(0.01);
    expect(o[0].player).toBe(0);
  });

  it('the place of impact at the last moment, and a later object under the same id, are no speed', () => {
    expect(acmi(1000, [{ X: 20400 }]).length).toBe(0);
    expect(acmi(1000, [{ X: 90000, Time: 1e9 + 30.25 }, { X: 90250, Time: 1e9 + 30.5 }, { X: 90500, Time: 1e9 + 30.75 }]).length).toBe(0);
  });

  const path = (x: (t: number) => number, y: (t: number) => number) => {
    const t = Float64Array.from({ length: 80 }, (_, k) => k * 0.25);
    return { t, x: Float32Array.from(t, x), y: Float32Array.from(t, y), z: new Float32Array(80).fill(5000) };
  };

  it("a motor's push is no turn, a turn is", () => {
    const boost = kinematics(path((t) => 150 * t * t, () => 0), 1).filter((k) => k.a === k.a);
    expect(Math.max(...boost.map((k) => k.a))).toBeGreaterThan(250);
    expect(Math.max(...boost.map((k) => k.turn))).toBeLessThan(1);
    // 300 m/s round a circle of 1,000 m: 90 m/s^2 across.
    const turn = kinematics(path((t) => 1000 * Math.sin(0.3 * t), (t) => 1000 * Math.cos(0.3 * t)), 1).filter((k) => k.turn === k.turn);
    expect(turn[20].turn).toBeGreaterThan(80);
    expect(turn[20].turn).toBeLessThan(95);
  });

  it('an aircraft put right by the network is of uneven speed, a hard turn is not', () => {
    expect(uneven(path((t) => 1000 * Math.sin(0.3 * t), (t) => 1000 * Math.cos(0.3 * t)), 10)).toBe(false);
    expect(uneven(path((t) => 250 * t + (t >= 10 ? 200 : 0), () => 0), 10)).toBe(true);
  });
});

describe('Dota 2 fog of war', () => {
  /** Radiant hero A near its base, Dire hero B walking in the far jungle; `follow`: A's cursor stays on B. */
  function dota(follow: boolean) {
    const rows: Record<string, number | string | undefined>[] = [];
    for (let k = 0; k < 150; k++) {
      const t = k / 7.5;
      const bx = 5000 + t * 100;
      rows.push({ event: 'position', time: t, slot: 0, hero: 'A', team: 'Radiant', x: -5000, y: -5000, z: 128, cursorX: follow ? bx : -4800, cursorY: follow ? 5000 : -4800 });
      rows.push({ event: 'position', time: t, slot: 5, hero: 'B', team: 'Dire', x: bx, y: 5000, z: 128, cursorX: bx, cursorY: 5000 });
    }
    const dm = dotaMatchOf(columns(rows), null, 'synthetic');
    return DOTA_SIGNALS.find((x) => x.id === 'dota.cursor')!.observe(dm.input, makeKit(dm.input));
  }
  it('the cursor following a hero in the fog', () => {
    expect(dota(false).filter((o) => o.player === 0).length).toBe(0);
    const o = dota(true).filter((x) => x.player === 0);
    expect(o.length).toBeGreaterThan(0);
    expect(o[0].value).toBeGreaterThan(10);
  });

  it('spells on the ground where a hidden hero stands; not orders at a unit, and many clicks are one moment', () => {
    const rows: Record<string, number | string | undefined>[] = [];
    for (let k = 0; k < 150; k++) {
      const t = k / 7.5;
      rows.push({ event: 'position', time: t, slot: 0, hero: 'A', team: 'Radiant', x: -5000, y: -5000, z: 128 });
      rows.push({ event: 'position', time: t, slot: 5, hero: 'B', team: 'Dire', x: 5000, y: 5000, z: 128 });
    }
    const order = (time: number, other: string) => ({ event: 'order', time, slot: 0, hero: 'A', team: 'Radiant', x: 5050, y: 5000, z: 128, other });
    rows.push(order(8, 'cast_target'), order(9, 'cast_position'), order(9.4, 'cast_position'), order(9.8, 'cast_position'), order(12, 'move_to_position'), order(15, 'attack_move'));
    const dm = dotaMatchOf(columns(rows), null, 'synthetic');
    const o = DOTA_SIGNALS.find((x) => x.id === 'dota.order')!.observe(dm.input, makeKit(dm.input));
    expect(o.map((x) => x.t1 - 1)).toEqual([9, 15]);
    expect(o.every((x) => x.value === 1)).toBe(true);
  });
});

describe('VALORANT and table games', () => {
  it('counts head and wall hits per player', () => {
    const doc = [
      { configuration: { teams: [{ teamId: { value: 1 }, playersInTeam: [{ value: 1 }] }, { teamId: { value: 2 }, playersInTeam: [{ value: 2 }] }], players: [{ playerId: { value: 1 }, displayName: 'A' }, { playerId: { value: 2 }, displayName: 'B' }] } },
      { metadata: { eventTime: { omittingPauses: '10s' } }, damageEvent: { causerId: { value: 1 }, victimId: { value: 2 }, location: 'HEAD', damageAmount: 150, killEvent: true, wallPen: true } },
      { metadata: { eventTime: { omittingPauses: '20s' } }, damageEvent: { causerId: { value: 2 }, victimId: { value: 1 }, location: 'BODY', damageAmount: 40, wallPen: false } },
    ];
    const vm = valMatchOf(doc, 'synthetic')!;
    const head = VAL_SIGNALS[0].observe(vm.input, makeKit(vm.input));
    expect(head.map((o) => [o.player, o.value])).toEqual([[0, 1], [1, 0]]);
  });

  it('drops placeholder samples at the origin', () => {
    const rows = [0, 1, 2, 3].map((k) => ({ event: 'position', time: k * 0.1, player: 'A', team: 'x', x: k === 2 ? 0 : 10 + k, y: k === 2 ? 0 : 5, z: 0, dirX: 1, dirY: 0, dirZ: 0 }));
    const { input } = tableMatch(columns(rows), 'synthetic', { game: 't', rules: makeRules(), scale: 1, rate: 10, position: ['position'], kill: [], shot: [], eye: 1.6 });
    expect(input.tracks[0].t.length).toBe(3);
  });
});

function makeRules() {
  return { fovDeg: 90, vfovDeg: 60, lagSec: 0.1, memorySec: 3, calloutSec: 0.5, reactionFloorSec: 0.15, head: { up: 0, radius: 0.1 }, body: { up: -0.4, radius: 0.25 }, trackIsEye: true };
}
