import { describe, expect, it } from 'vitest';
import { readMission, missionToPlan } from './missions';
import { fogMiz } from './fixtures/fogMission';
import { redactPlan, redactValue, seenBy } from './fog';
import { readPlan } from './plan';
import { usePlanStore } from '../state/planStore';
import { threatIn } from './missions/briefingContacts';
import { riskAreas } from './router';

const labels = (p: ReturnType<typeof missionToPlan>) => p.figures.map((f) => f.label).sort();

describe('fog of war on a DCS mission', () => {
  it('reads who sees what: coalition, hidden, late activation, the forced map view, zones, drawings, bullseyes', async () => {
    const m = await readMission('fog.miz', fogMiz());
    expect(m.visibility).toContain('dcs.view.limited');
    const vis = Object.fromEntries(m.groups.map((g) => [g.name, g.vis]));
    expect(vis['Viper 1']).toEqual(['blue']);
    expect(vis.Reserve).toEqual([]);
    expect(vis['Hidden SAM']).toEqual([]);
    // Allies only on the map: the red CAP is red's own.
    expect(vis['Red CAP']).toEqual(['red']);
    const place = (n: string) => m.places.find((p) => p.name === n);
    expect(place('Secret zone')?.vis).toEqual([]);
    expect(place('Bullseye (Blue)')?.vis).toEqual(['blue']);
    expect(place('AAA reported')?.vis).toEqual(['blue']);
    expect(place('Red rally')?.vis).toEqual(['red']);
    expect(place('maker note')?.vis).toEqual([]);
    // Briefings in both languages, each task for its side; the picture of blue's briefing.
    const b = m.info?.briefings ?? [];
    expect(b.filter((x) => x.lang === 'de').length).toBe(3);
    expect(b.find((x) => !x.lang && x.vis?.[0] === 'red')?.text).toMatch(/Guard the valley/);
    expect(m.pictureFiles?.map((p) => [p.name, p.vis])).toEqual([['briefing.png', ['blue']]]);
  });

  it('shows each side its own units, orders and briefing, and the maker everything', async () => {
    const plan = missionToPlan(await readMission('fog.miz', fogMiz()));
    expect(plan.fog?.on).toBe(true);
    const blue = redactPlan(plan, { side: 'blue', maker: false });
    const red = redactPlan(plan, { side: 'red', maker: false });
    const none = redactPlan(plan, { side: null, maker: false });
    expect(labels(blue).filter((l) => /Viper|Reserve|SAM|CAP/.test(l))).toEqual(['Viper 1-1', 'Viper 1-2']);
    expect(labels(red).filter((l) => /Viper|Reserve|SAM|CAP/.test(l))).toEqual(['Red CAP 1']);
    expect(none.figures.filter((f) => /Viper|Reserve|SAM|CAP/.test(f.label))).toEqual([]);
    expect(redactPlan(plan, { side: 'blue', maker: true })).toBe(plan);
    // Routes and tasks of the other side never reach a side; the mission's groups list neither hidden nor other-side groups.
    const ids = new Set(blue.figures.map((f) => f.id));
    expect(blue.arrows.every((a) => !a.figure || ids.has(a.figure))).toBe(true);
    expect(blue.mission?.groups.map((g) => g.name)).toEqual(['Viper 1']);
    const text = JSON.stringify(blue);
    for (const secret of ['SAM radar', 'Hidden SAM', 'Reserve', 'Red CAP', 'Guard the valley', 'Secret zone', 'maker note', 'Red rally']) expect(text).not.toContain(secret);
    expect(JSON.stringify(red)).not.toContain('Viper');
    // After the round: everyone sees everything.
    const after = { ...plan, fog: { on: true, reveal: true } };
    expect(redactPlan(after, { side: 'blue', maker: false })).toBe(after);
  });

  it('puts the briefing\'s expected contact on the side\'s map, from what the side can read only', async () => {
    const plan = missionToPlan(await readMission('fog.miz', fogMiz()));
    const blue = redactPlan(plan, { side: 'blue', maker: false });
    const contacts = blue.areas.filter((a) => a.expected);
    const sa6 = contacts.find((a) => a.expected?.threat === 'SA-6');
    // Bullseye 090/10: ten nautical miles east of blue's bullseye (x north, z east).
    expect(sa6?.centre.x).toBeCloseTo(0, 0);
    expect(sa6?.centre.z).toBeCloseTo(18520, 0);
    expect(sa6?.expected?.source).toBe('briefing');
    expect(sa6?.expected?.quote).toMatch(/SA-6 at bullseye/);
    // Near WP 2 of the player's flight.
    const migs = contacts.find((a) => /MiG/.test(a.expected?.threat ?? ''));
    expect(migs?.centre).toMatchObject({ x: 20000, z: 20000 });
    // The marker on blue's map that reads "AAA reported".
    expect(contacts.some((a) => a.expected?.source === 'marker' && a.expected.threat === 'AAA')).toBe(true);
    // Never at the hidden SAM (21000, 1000), which only the mission maker knows.
    expect(contacts.some((a) => Math.hypot(a.centre.x - 21000, a.centre.z - 1000) < 100)).toBe(false);
    // Red reads nothing of blue's.
    expect(redactPlan(plan, { side: 'red', maker: false }).areas.some((a) => a.expected?.threat === 'SA-6')).toBe(false);
    // Labelled as a maybe.
    expect(blue.notes.some((n) => n.text === '? SA-6')).toBe(true);
  });

  it('keeps expected contact out of the route finder unless asked, and at the weight asked', async () => {
    const plan = missionToPlan(await readMission('fog.miz', fogMiz()));
    const blue = redactPlan(plan, { side: 'blue', maker: false });
    expect(riskAreas(blue)).toEqual([]);
    const risk = riskAreas({ ...blue, avoidContact: 4 });
    expect(risk.length).toBe(blue.areas.filter((a) => a.expected).length);
    expect(risk.every((r) => r.weight === 4)).toBe(true);
  });

  it('reads threats in more than one language', () => {
    expect(threatIn('Flugabwehr im Norden')?.word).toBe('Flugabwehr');
    expect(threatIn('SA-10 battery')?.reach).toBe(45000);
    expect(threatIn('nothing here')).toBeNull();
  });

  it('saves and reads back what each thing is for, the fog and expected contact', async () => {
    const plan = missionToPlan(await readMission('fog.miz', fogMiz()));
    const back = readPlan(JSON.stringify(plan));
    expect(back.fog).toEqual({ on: true });
    expect(back.figures.map((f) => f.vis)).toEqual(plan.figures.map((f) => f.vis));
    expect(back.areas.filter((a) => a.expected).length).toBe(plan.areas.filter((a) => a.expected).length);
    expect(back.mission?.groups.map((g) => g.vis)).toEqual(plan.mission?.groups.map((g) => g.vis));
  });
});

describe('the redaction rule', () => {
  it('drops objects whose vis leaves the side out, anywhere in lists, and nothing else', () => {
    const v = { a: [{ id: 1, vis: ['x'] }, { id: 2 }, { id: 3, vis: [] }], b: { c: [{ vis: ['y'], k: [{ vis: ['x'] }] }] }, d: 4 };
    expect(redactValue(v, 'x')).toEqual({ a: [{ id: 1, vis: ['x'] }, { id: 2 }], b: { c: [] }, d: 4 });
    expect(redactValue(v, 'y')).toEqual({ a: [{ id: 2 }], b: { c: [{ vis: ['y'], k: [] }] }, d: 4 });
    expect(seenBy(undefined, null)).toBe(true);
    expect(seenBy([], 'x')).toBe(false);
  });
});

describe('the board under fog of war', () => {
  it('shows the side its part, keeps the whole plan, and takes edits into it', async () => {
    const plan = missionToPlan(await readMission('fog.miz', fogMiz()));
    const st = usePlanStore.getState;
    st().setView({ side: 'blue', maker: false });
    st().replacePlan(plan);
    expect(st().full).toBe(plan);
    expect(st().plan.figures.some((f) => f.label === 'SAM radar')).toBe(false);
    // An edit of blue's: a figure renamed lands in the whole plan; red's units stay in it.
    const viper = st().plan.figures.find((f) => f.label === 'Viper 1-1')!;
    st().setLabel(viper.id, 'Lead');
    expect(st().full!.figures.find((f) => f.id === viper.id)?.label).toBe('Lead');
    expect(st().full!.figures.some((f) => f.label === 'SAM radar')).toBe(true);
    expect(st().full!.mission?.groups.some((g) => g.name === 'Hidden SAM')).toBe(true);
    // Red's view, then the maker's.
    st().setView({ side: 'red', maker: false });
    expect(st().plan.figures.some((f) => f.label === 'Lead')).toBe(false);
    expect(st().plan.figures.some((f) => f.label === 'Red CAP 1')).toBe(true);
    st().setView({ side: 'red', maker: true });
    expect(st().plan.figures.some((f) => f.label === 'SAM radar')).toBe(true);
    // After the round, everyone's view is the whole.
    st().setView({ side: 'blue', maker: false });
    st().setReveal(true);
    expect(st().plan.figures.some((f) => f.label === 'SAM radar')).toBe(true);
    st().setReveal(false);
    expect(st().plan.figures.some((f) => f.label === 'SAM radar')).toBe(false);
    st().setView({ side: null, maker: false });
  });
});
