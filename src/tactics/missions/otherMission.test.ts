import { describe, expect, it } from 'vitest';
import { missionToPlan, readMission, type MissionGroup, type MissionState } from './index';
import { planToMission } from './fromPlan';
import { writeDcsMiz } from './dcsWrite';
import { writeArmaMission } from './armaWrite';
import { forMissionFile } from './otherMission';

const at = (x: number, z: number, y = 0) => ({ x, y, z });
const group = (name: string, side: string, category: MissionGroup['category'], type: string, x: number, more: Partial<MissionGroup> = {}): MissionGroup => ({
  name,
  side,
  category,
  units: [{ name: `${name} 1`, type, category, at: at(x, 100, category === 'air' ? 3000 : 0), yaw: 0 }],
  route: [{ at: at(x, 100, category === 'air' ? 3000 : 0) }, { at: at(x + 5000, 100, category === 'air' ? 3000 : 0) }],
  ...more,
});
const state = (title: string, groups: MissionGroup[]): MissionState => ({ format: 'dcs-miz', game: 'dcs', title, map: 'Caucasus', sides: [{ id: 'blue', name: 'Blue' }, { id: 'red', name: 'Red' }] as MissionState['sides'], groups, places: [], notes: [] });
const miz = async (title: string, groups: MissionGroup[]) => (await writeDcsMiz(state(title, groups), null, 'Caucasus')).bytes;
const open = (bytes: Uint8Array, name = 'strike.miz') => readMission(name, bytes);

const strike = () =>
  miz('strike', [
    group('Viper', 'blue', 'air', 'F-16C_50', 0),
    group('Eagle', 'blue', 'air', 'F-15C', 1000, { route: [{ at: at(1000, 100, 3000), tasks: [{ name: 'Escort', kind: 'escort', target: 'Viper' }] }, { at: at(9000, 100, 3000) }] }),
    group('Tanks', 'red', 'ground', 'T-72B', 40000),
  ]);
const other = () => miz('other', [group('Convoy', 'red', 'ground', 'Ural-375', 70000), group('Harbour guard', 'red', 'ground', 'BTR-80', 71000), group('Depot', 'red', 'ground', 'Ural-375', 72000)]);

describe('a plan written into another file than its own', () => {
  it('a new mission of a plan that came from one keeps whom a flight escorts', async () => {
    const plan = missionToPlan(await open(await strike()));
    const { bytes, summary } = await writeDcsMiz(planToMission(plan), null, 'Caucasus');
    expect(summary.warnings.map((w) => w.code)).not.toContain('no-target');
    const back = await open(bytes);
    const viper = back.groups.find((g) => g.name === 'Viper')!;
    expect(back.groups.find((g) => g.name === 'Eagle')!.route[0].tasks?.find((x) => x.kind === 'escort')?.target).toBe(viper.ref);
  });

  it("another mission's groups of the same numbers are not the plan's: they stay, the plan's come beside them", async () => {
    const plan = missionToPlan(await open(await strike()));
    plan.figures = plan.figures.filter((f) => !f.label.startsWith('Tanks'));
    const file = await other();
    const before = await open(file, 'other.miz');
    const { m, other: isOther } = await forMissionFile(planToMission(plan), plan.mission, 'dcs-miz', file);
    expect(isOther).toBe(true);
    const { bytes, summary } = await writeDcsMiz(m, file);
    expect(summary).toMatchObject({ changed: [], removed: [], added: ['Viper', 'Eagle'] });
    const after = await open(bytes, 'other.miz');
    for (const g of before.groups) expect(after.groups.find((x) => x.ref === g.ref)).toEqual(g);
    expect(after.groups).toHaveLength(5);
  });

  it('its own file, also saved again with a group renamed there, is written into as before', async () => {
    const file = await strike();
    const plan = missionToPlan(await open(file));
    plan.mission!.groups[0].name = 'Viper flight';
    const mission = planToMission(plan);
    const r = await forMissionFile(mission, plan.mission, 'dcs-miz', file);
    expect(r.other).toBe(false);
    expect(r.m).toBe(mission);
  });

  it("another game's mission gets its own kinds of unit, not the names of the first game", async () => {
    const plan = missionToPlan(await open(await strike()));
    const { m } = await forMissionFile(planToMission(plan), plan.mission, 'arma-sqm', null);
    const { bytes } = await writeArmaMission(m, null, 'Altis');
    const text = new TextDecoder().decode(bytes);
    expect(text).not.toMatch(/F-16C_50|T-72B/);
    expect((await readMission('mission.sqm', bytes)).groups).toHaveLength(3);
  });
});
