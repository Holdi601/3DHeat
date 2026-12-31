import { describe, expect, it } from 'vitest';
import { parseBlk, blkChild, blkStr } from './blk';
import { readWtMission } from './wt';
import { missionToPlan, readMission } from './index';
import { planToMission } from './fromPlan';
import { newWtMissionText, patchWtMissionText, writeWtBlk } from './wtWrite';
import { routeOf } from '../plan';

/** A small user mission as the editor saves one, every name and number made up. */
const MISSION = `selected_tag:t=""
bin_dump_file:t=""
mission_settings{
  player{
    army:i=1
    wing:t="hawk"
  }
  mission{
    level:t="levels/test_level.bin"
    type:t="singleMission"
    environment:t="9"
    weather:t="cloudy"
    stars{
      year:i=1943
      month:i=7
      day:i=5
    }
  }
}
triggers{
  isCategory:b=yes
  is_enabled:b=yes
  attack{
    is_enabled:b=yes
    actions{
      unitAttackTarget{
        object:t="hawk"
        target:t="column"
      }
    }
  }
}
units{
  armada{
    name:t="hawk"
    tm:m=[[0.0, 0.0, 1.0] [0.0, 1.0, 0.0] [-1.0, 0.0, 0.0] [1000.0, 1500.0, 2000.0]]
    unit_class:t="bf-109f-4"
    // the flight
    props{
      army:i=1
      count:i=2
      attack_type:t="fire_at_will"
    }
    way{
      hawk_wp_01{
        type:t="normal"
        tm:m=[[1.0, 0.0, 0.0] [0.0, 1.0, 0.0] [0.0, 0.0, 1.0] [1000.0, 1500.0, 6000.0]]
        props{
          speed:r=360.0
        }
      }
      hawk_wp_02{
        type:t="normal"
        tm:m=[[1.0, 0.0, 0.0] [0.0, 1.0, 0.0] [0.0, 0.0, 1.0] [5000.0, 1500.0, 6000.0]]
        props{
          speed:r=360.0
        }
      }
    }
  }
  tankModels{
    name:t="column"
    tm:m=[[1.0, 0.0, 0.0] [0.0, 1.0, 0.0] [0.0, 0.0, 1.0] [3000.0, 20.0, 4000.0]]
    unit_class:t="germ_pzkpfw_V_ausf_d_panther"
    props{
      army:i=2
      count:i=3
      attack_type:t="hold_fire"
    }
    way{
    }
  }
}
areas{
  target_zone{
    type:t="Sphere"
    tm:m=[[300.0, 0.0, 0.0] [0.0, 300.0, 0.0] [0.0, 0.0, 300.0] [3000.0, 20.0, 4000.0]]
  }
}
`;

const planOf = () => missionToPlan(readWtMission(MISSION, 'test.blk'));

describe('the BLK reader', () => {
  it('reads parameters with their types, blocks, comments and spans', () => {
    const b = parseBlk('a:i=3\nb{ c:t="x~"y" // note\n d:p2=1.5, 2 }\n');
    expect(b.params[0]).toMatchObject({ name: 'a', type: 'i', raw: '3' });
    const c = blkChild(b, 'b')!;
    expect(blkStr(c, 'c')).toBe('x"y');
    expect(c.params[1]).toMatchObject({ type: 'p2', raw: '1.5, 2' });
    expect('a:i=3\nb{ c:t="x~"y" // note\n d:p2=1.5, 2 }\n'.slice(c.open, c.end)).toBe('{ c:t="x~"y" // note\n d:p2=1.5, 2 }');
    expect(() => parseBlk('a{ b:i=1')).toThrow(/line 1/);
  });
});

describe('War Thunder user missions', () => {
  it('reads units, sides, routes, weapons states, areas, level, time and date', () => {
    const m = readWtMission(MISSION, 'test.blk');
    expect(m.map).toBe('War Thunder: test_level');
    expect(m.info).toMatchObject({ start: 9 * 3600, date: { year: 1943, month: 7, day: 5 }, weather: { preset: 'cloudy' } });
    expect(m.groups.map((g) => [g.name, g.side, g.category])).toEqual([
      ['hawk', 'blue', 'air'],
      ['column', 'red', 'ground'],
    ]);
    const hawk = m.groups[0];
    // z mirrored; facing north is yaw 0.
    expect(hawk.units[0].at).toEqual({ x: 1000, y: 1500, z: -2000 });
    expect(hawk.units[0].yaw).toBeCloseTo(0);
    expect(hawk.route.map((w) => w.at.z)).toEqual([-2000, -6000, -6000]);
    expect(hawk.route[1].speed).toBeCloseTo(100);
    expect(m.groups[1].route[0].tasks).toEqual([{ name: 'attack_type', kind: 'roe', state: 'hold' }]);
    expect(m.places[0]).toMatchObject({ kind: 'zone', radius: 300 });
  });

  it('writes the file back unchanged when the board is unchanged, and changes only what moved', () => {
    const plan = planOf();
    expect(patchWtMissionText(MISSION, planToMission(plan)).text).toBe(MISSION);
    const hawk = plan.figures.find((f) => f.label === 'hawk')!;
    routeOf(plan, hawk.id, 0)!.points[2].x = 5500;
    const tank = plan.figures.find((f) => f.label === 'column')!;
    // It faced east; now north.
    tank.keys[0] = { ...tank.keys[0], yaw: 0 };
    plan.tasks.find((t) => t.kind === 'roe' && t.figures.includes(tank.id))!.state = 'free';
    const r = patchWtMissionText(MISSION, planToMission(plan));
    expect(r.summary.changed.sort()).toEqual(['column', 'hawk']);
    const a = MISSION.split('\n');
    const b = r.text.split('\n');
    expect(a.filter((l, i) => l !== b[i]).map((l) => l.trim().split('=')[0])).toEqual(['tm:m', 'tm:m', 'attack_type:t']);
    const m = readWtMission(r.text, 'x.blk');
    expect(m.groups[0].route[2].at.x).toBe(5500);
    expect(m.groups[1].units[0].yaw).toBeCloseTo(0);
    expect(m.groups[1].route[0].tasks?.[0].state).toBe('free');
  });

  it('says that one plane of a flight moved by itself is not written', () => {
    const codes = (label: string) => {
      const plan = planOf();
      const f = plan.figures.find((x) => x.label === label)!;
      f.keys[0] = { ...f.keys[0], x: f.keys[0].x + 500 };
      return patchWtMissionText(MISSION, planToMission(plan)).summary.warnings.map((w) => w.code);
    };
    expect(codes('hawk 2')).toEqual(['wt-count']);
    expect(codes('hawk')).toEqual([]);
  });

  it('adds waypoints and units, takes units out, keeps triggers', () => {
    const plan = planOf();
    const hawk = plan.figures.find((f) => f.label === 'hawk')!;
    routeOf(plan, hawk.id, 0)!.points.push({ x: 9000, y: 0, z: -9000 });
    plan.figures = plan.figures.filter((f) => !f.label.startsWith('column'));
    const layer = plan.layers.find((l) => l.name === 'Red')!.id;
    plan.figures.push({ id: 'n1', kind: 'm1a2-abrams', team: 'red', label: 'New tank', keys: { 0: { x: 100, y: 10, z: -100, yaw: 0 } }, from: 0, layer });
    // A new plan object, as every board edit makes one (routes are worked out once per plan).
    const edited = { ...plan, arrows: [...plan.arrows, { id: 'na', step: 0, team: 'red', style: 'move' as const, points: [{ x: 100, y: 10, z: -100 }, { x: 600, y: 10, z: -100 }], figure: 'n1', layer }] };
    const r = patchWtMissionText(MISSION, planToMission(edited));
    expect(r.summary.removed).toEqual(['column']);
    expect(r.summary.added).toEqual(['New_tank']);
    const m = readWtMission(r.text, 'x.blk');
    expect(m.groups.map((g) => g.name)).toEqual(['hawk', 'New_tank']);
    // Drawn on the ground: flown at the height before it.
    expect(m.groups[0].route[3].at).toEqual({ x: 9000, y: 1500, z: -9000 });
    expect(m.groups[1].units[0].type).toBe('us_m1a2_abrams');
    expect(m.groups[1].route[1].at.x).toBe(600);
    expect(r.text).toContain('unitAttackTarget{');
    expect(r.text).toContain('hawk_wp_02{');
  });

  it('makes a new mission on a level, the first Blue unit the player', async () => {
    const plan = { ...planOf(), mission: undefined };
    const { text, summary } = newWtMissionText('test_level', planToMission(plan));
    expect(summary.mode).toBe('new');
    const m = readWtMission(text, 'new.blk');
    expect(m.map).toBe('War Thunder: test_level');
    expect(m.groups).toHaveLength(2);
    expect(blkStr(blkChild(blkChild(parseBlk(text), 'mission_settings'), 'player'), 'wing')).toBe('hawk');
    const out = writeWtBlk(planToMission(plan), null, 'test_level');
    expect((await readMission('new.blk', out.bytes)).groups).toHaveLength(2);
    // The board's attack on the column, read from the mission's trigger, is now a trigger of the new mission's own.
    const back = readWtMission(text, 'new.blk');
    expect(back.groups[0].route.flatMap((w) => w.tasks ?? [])).toContainEqual(expect.objectContaining({ kind: 'attack', target: 'column' }));
  });
});

describe('War Thunder triggers and flights', () => {
  it('reads a block of several units as that many figures, and its triggers as tasks', () => {
    const m = readWtMission(MISSION, 'test.blk');
    expect(m.groups.map((g) => g.units.length)).toEqual([2, 3]);
    expect(m.groups[1].units.map((u) => u.ref)).toEqual(['column', 'column#2', 'column#3']);
    // In rows of three: the second tank of the column stands beside the first.
    const [a, b] = m.groups[1].units;
    expect(Math.hypot(a.at.x - b.at.x, a.at.z - b.at.z)).toBeGreaterThan(5);
    expect(m.groups[0].route[0].tasks).toEqual([
      { name: 'attack_type', kind: 'roe', state: 'free' },
      { name: 'attack', kind: 'attack', target: 'column' },
    ]);
  });

  it('writes the board tasks as triggers of its own, reads them back, and leaves the file as it was on a second save', () => {
    const plan = planOf();
    const tank = plan.figures.find((f) => f.label === 'column')!;
    const hawk = plan.figures.find((f) => f.label === 'hawk')!;
    const wing = plan.figures.find((f) => f.label === 'hawk 2')!;
    plan.tasks.push(
      { id: 'k1', kind: 'follow', team: 'blue', figures: [wing.id], step: 0, target: hawk.id, start: 0 },
      { id: 'k2', kind: 'cas', team: 'blue', figures: [hawk.id], step: 0, points: [{ x: 3000, y: 20, z: -4000 }, { x: 3400, y: 20, z: -4000 }], on: { step: 0, from: 1 } },
      { id: 'k3', kind: 'hold', team: 'red', figures: [tank.id], step: 0, duration: 60, start: 0 },
    );
    const r = patchWtMissionText(MISSION, planToMission(plan));
    const root = parseBlk(r.text);
    const folder = blkChild(blkChild(root, 'triggers'), 'p3d_plan')!;
    expect(folder.blocks.map((b) => b.name)).toEqual(['p3d_hawk_cas', 'p3d_column_hold']);
    expect(r.summary.changed.sort()).toEqual(['column', 'hawk']);
    // The close air support waits for the flight at its first waypoint, and attacks the tanks standing in the area.
    const cas = blkChild(folder, 'p3d_hawk_cas')!;
    expect(blkStr(blkChild(blkChild(cas, 'conditions'), 'unitWhenInArea'), 'target')).toBe('p3d_hawk_cas_wp');
    expect(blkStr(blkChild(blkChild(cas, 'actions'), 'unitAttackTarget'), 'target')).toBe('column');
    expect(blkChild(blkChild(root, 'areas'), 'p3d_hawk_cas_wp')).toBeTruthy();
    // The hold: the tanks stop for a minute.
    expect(blkChild(blkChild(folder, 'p3d_column_hold'), 'actions')!.blocks.map((b) => b.name)).toEqual(['unitSetProperties', 'wait', 'unitSetProperties']);
    // A follow by a wingman of the same block: the block is one unit in the game, so it follows itself; not written.
    expect(r.summary.warnings).toContainEqual(expect.objectContaining({ code: 'no-target' }));
    // The mission's own trigger is left as it was.
    expect(r.text).toContain('  attack{\n    is_enabled:b=yes\n    actions{\n      unitAttackTarget{');
    const back = readWtMission(r.text, 'x.blk');
    expect(back.groups[0].route[1].tasks).toContainEqual(expect.objectContaining({ kind: 'cas' }));
    expect(back.groups[1].route[0].tasks).toContainEqual(expect.objectContaining({ kind: 'hold', duration: 60 }));
    expect(back.places.map((p) => p.name)).toEqual(['target_zone']);
    // Opened again and saved: not a byte changes.
    expect(patchWtMissionText(r.text, planToMission(missionToPlan(back))).text).toBe(r.text);
    // The tasks taken off the board: the folder and its areas go.
    const bare = missionToPlan(back);
    bare.tasks = bare.tasks.filter((t) => t.kind !== 'cas' && t.kind !== 'hold');
    const gone = patchWtMissionText(r.text, planToMission(bare)).text;
    expect(gone).not.toContain('p3d_');
    expect(gone).toBe(MISSION);
  });

  it('moves and resizes the mission zones, adds new ones, and says when a task of the mission was changed', () => {
    const plan = planOf();
    const zone = plan.areas.find((a) => a.label === 'target_zone')!;
    zone.centre = { ...zone.centre, x: 3500 };
    zone.radius = 450;
    plan.areas.push({ id: 'a2', step: 0, team: 'blue', centre: { x: 0, y: 0, z: 0 }, radius: 200, label: 'rally zone', layer: zone.layer });
    const attack = plan.tasks.find((t) => t.kind === 'attack')!;
    attack.target = undefined;
    attack.points = [{ x: 50, y: 0, z: 50 }];
    const r = patchWtMissionText(MISSION, planToMission(plan));
    const areas = blkChild(parseBlk(r.text), 'areas')!;
    expect(areas.blocks.map((b) => b.name)).toEqual(['target_zone', 'rally_zone']);
    const m = readWtMission(r.text, 'x.blk');
    expect(m.places[0]).toMatchObject({ at: { x: 3500, z: -4000 }, radius: 450 });
    expect(m.places[1]).toMatchObject({ name: 'rally_zone', radius: 200 });
    expect(r.summary.warnings).toContainEqual({ code: 'wt-trigger', group: 'hawk', what: 'attack' });
  });
});
