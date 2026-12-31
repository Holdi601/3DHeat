import { describe, expect, it } from 'vitest';
import { isDangerous, ocapNearMisses, weaponOfMarker, type OcapPose, type OcapShot, type OcapWorld } from './ocapNearMiss';
import { ocapHints, ocapTable, parseOcap } from './ocap';
import { FewNumbers, Words } from './words';

/** Made-up people: id -> their place at a frame. */
function world(who: Record<number, { side: string; at: (f: number) => [number, number, number]; cls?: string; crew?: number }>, shots: OcapShot[], hits: OcapWorld['hits'] = []): OcapWorld {
  return {
    delay: 1,
    targets: Object.entries(who).map(([id, w]) => ({ id: Number(id), unit: !w.cls, cls: w.cls ?? '', from: 0, to: 100 })),
    pose: (id, f): OcapPose | null => {
      const w = who[id];
      if (!w || f < 0 || f > 100) return null;
      const [x, y, z] = w.at(f);
      return { x, y, z, dir: 0, alive: 1, side: w.side, rides: false, crew: w.crew ?? 0 };
    },
    shots,
    hits,
  };
}
const still = (side: string, x: number, y: number, z = 10) => ({ side, at: (): [number, number, number] => [x, y, z] });
const shot = (end: [number, number, number], shooter = 1): OcapShot => ({ shooter, frame: 5, end, weapon: '' });

describe('near misses of an Arma recording', () => {
  it('a bullet past someone, lifted by its fall, and its own side left out', () => {
    // 400 m on, ending 200 m behind; 1.2 m beside them, at their chest.
    const m = ocapNearMisses(world({ 1: still('WEST', 0, 0), 2: still('EAST', 1.5, 400), 3: still('WEST', -1.5, 300), 4: still('CIV', 0, 200) }, [shot([0, 600, 11.5])]));
    expect(m).toHaveLength(1);
    expect(m[0]).toMatchObject({ victim: 2, shooter: 1, role: 'target', calc: true });
    expect(m[0].miss.kind).toBe('beside');
    expect(m[0].miss.distance).toBeCloseTo(Math.hypot(1.2, 11.5 + 1.09 - 11.8));
    // To its left as it faces north.
    expect(m[0].miss.right).toBeCloseTo(-1.5);
    // The round's way is 1.09 m over the straight line there (1 s flight).
    expect(m[0].close![2]).toBeCloseTo(11.5 + (9.81 / 2) * (2 / 3) * (1 / 3), 2);
    expect(m[0].impact).toEqual([0, 600, 11.5]);
  });

  it('a shot into the ground before someone is short, one at a wall before them cover', () => {
    const short = ocapNearMisses(world({ 1: still('WEST', 0, 0), 2: still('EAST', 0, 100) }, [shot([0, 94, 10])]))[0];
    expect(short.miss.kind).toBe('short');
    expect(short.miss.distance).toBeCloseTo(5.75);
    expect(short.calc).toBe(false);
    const wall = ocapNearMisses(world({ 1: still('WEST', 0, 0), 2: still('EAST', 1, 100) }, [shot([0, 90, 11.4])]))[0];
    expect(wall.miss.kind).toBe('cover');
    expect(wall.miss.distance).toBeCloseTo(0.7, 1);
    // A hill 60 m before them is no cover of theirs.
    expect(ocapNearMisses(world({ 1: still('WEST', 0, 0), 2: still('EAST', 1, 200) }, [shot([0, 140, 11.4])]))).toEqual([]);
  });

  it('a hit takes the shot that ended nearest its victim, the others stay misses', () => {
    const who = { 1: still('WEST', 0, 0), 2: still('EAST', 0, 100), 3: still('EAST', 4, 100) };
    const m = ocapNearMisses(world(who, [shot([0.1, 99.9, 11]), shot([2, 150, 11.4])], [{ frame: 5, shooter: 1, victim: 2 }]));
    // The first struck 2: a bystander's row for 3 only. The second passed both.
    expect(m.map((r) => [r.victim, r.role])).toEqual([[3, 'bystander'], [2, 'target'], [3, 'bystander']]);
    // Ended in the air at someone's body with no hit written: neither.
    expect(ocapNearMisses(world({ 1: who[1], 2: who[2] }, [shot([0.6, 100, 11.4])]))).toEqual([]);
  });

  it('meets a runner where they are when it passes', () => {
    // Running 5 m/s across; fired half a frame into frame 5: at 27.5 m then.
    const m = ocapNearMisses(world({ 1: still('WEST', 27.5, 0), 2: { side: 'EAST', at: (f) => [5 * f, 60, 10] } }, [shot([29.5, 120, 11.4])]))[0];
    expect(m.at[0]).toBeCloseTo(28, 0);
    expect(m.miss.distance).toBeLessThan(0.6);
  });

  it('a mortar shell is carried to the ground, worked out; a grenade at rest is where it lies', () => {
    const who = { 1: still('WEST', 0, 0), 2: still('GUER', 0, 500) };
    const shell: OcapShot = { shooter: 1, frame: 5, weapon: '81mm HE', track: [[5, [0, 40, 80]], [6, [0, 250, 200]], [7, [0, 400, 90]], [8, [0, 480, 40]]] };
    const s = ocapNearMisses(world(who, [shell]));
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ calc: true, weapon: '81mm HE' });
    expect(s[0].miss.kind).toBe('over');
    // 80 m on and 50 m down a second: the ground, 30 m under, 0.6 s on and 48 m further.
    expect(s[0].impact).toBeNull();
    expect(s[0].close![1]).toBeCloseTo(528);
    const thrown: OcapShot = { shooter: 1, frame: 5, weapon: 'Frag Grenade', track: [[5, [0, 470, 12]], [6, [0, 488, 10.1]], [7, [0, 490, 10]], [8, [0, 490, 10]], [9, [0, 490, 10]]] };
    const g = ocapNearMisses(world(who, [thrown]))[0];
    expect(g.miss.kind).toBe('short');
    expect(g.impact).toEqual([0, 490, 10]);
    expect(g.calc).toBe(false);
  });

  it('without heights tells only the shots that came down near someone, with no height', () => {
    const flat = { 1: still('WEST', 0, 0, NaN), 2: still('EAST', 0, 100, NaN) };
    const m = ocapNearMisses(world(flat, [shot([0, 90, NaN]), shot([1, 300, NaN])]));
    expect(m).toHaveLength(1);
    expect(m[0].miss.kind).toBe('short');
    expect(m[0].miss.up).toBeNaN();
    expect(m[0].miss.passUp).toBeNaN();
  });

  it('a manned vehicle can be missed, an empty one not', () => {
    const tank = (crew: number) => ({ ...still('EAST', 5, 100), cls: 'tank', crew });
    expect(ocapNearMisses(world({ 1: still('WEST', 0, 0), 2: tank(3) }, [shot([0, 200, 11.4])]))[0].miss.distance).toBeCloseTo(3.2);
    expect(ocapNearMisses(world({ 1: still('WEST', 0, 0), 2: tank(0) }, [shot([0, 200, 11.4])]))).toEqual([]);
  });

  it('knows what is no danger, and a weapon by its marker', () => {
    for (const s of ['Grenade - White Smoke', 'Stun Grenade', '[M252] 81mm Mortar - ILLUM', 'Grenade - MS IFF Strobe -1', 'Grenade - DM25 (white)']) expect(isDangerous(s)).toBe(false);
    for (const s of ['Frag Grenade', 'RPG-7V2 - PG-7VL - AT', '[L16] L16 Static Weapon - 81mm HE']) expect(isDangerous(s)).toBe(true);
    expect(weaponOfMarker('[Rifleman (AT)] Grenade - Frag Grenade')).toBe('Grenade - Frag Grenade');
  });

  it('are rows of the table at the one missed, with the shared columns', () => {
    const unit = (id: number, side: string, x: number, y: number, framesFired: unknown[] = []) => ({
      id, type: 'unit', name: `U${id}`, side, group: 'G', role: 'Rifleman', isPlayer: 1, startFrameNum: 0, framesFired,
      positions: Array.from({ length: 10 }, () => [[x, y, 10], 0, 1, 0, `U${id}`, 1, 'Rifleman']),
    });
    const text = JSON.stringify({
      missionName: 'Made up', worldName: 'Altis', captureDelay: 1, endFrame: 9,
      entities: [unit(1, 'WEST', 0, 0, [[3, [0, 200, 11.4]]]), unit(2, 'EAST', 2, 100)], events: [],
      Markers: [['magIcons/gear_81mm_ammo_ca.paa', 'Mortar - HE', 4, 6, 1, 'FFFFFF', -1, [[4, [2, 60, 60], 0, 1], [5, [2, 80, 30], 0, 1]], [1, 1], 'ICON', 'Solid']],
    });
    const t = parseOcap(text);
    // As the load has it, texts are numbers and what only a near miss has is as long as the near misses.
    const kept = ocapTable(text);
    expect(kept.data.filter((d) => Array.isArray(d))).toEqual([]);
    expect(kept.data.filter((d) => d instanceof FewNumbers).every((d) => (d as FewNumbers).values.length === 2)).toBe(true);
    expect(kept.data.filter((d) => d instanceof Words && d.ids.BYTES_PER_ELEMENT > 1)).toEqual([]);
    const c = (n: string) => t.data[t.columns.indexOf(n)];
    const rows = [...(c('Event') as string[]).keys()].filter((i) => (c('Event') as string[])[i] === 'nearmiss');
    expect(rows).toHaveLength(2);
    const [b, m] = rows;
    expect([c('Object')[b], c('other')[b], c('Killer')[b], c('missKind')[b], c('missRole')[b]]).toEqual(['U2 #2', 'U1 #1', 'U1', 'beside', 'target']);
    expect(c('missDistance')[b]).toBeCloseTo(1.7);
    expect(c('Weapon')[m]).toBe('Mortar - HE');
    expect(c('missCalc')[m]).toBe(1);
    expect(c('missDistance')[0]).toBeNaN();
    expect(t.numeric.length).toBe(t.columns.length);
    expect(t.data.length).toBe(t.columns.length);
    expect(ocapHints(t).columns.extra).toEqual(expect.arrayContaining(['missDistance', 'missKind', 'closeZ']));
  });
});
