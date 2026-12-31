import { describe, expect, it } from 'vitest';
import { readMission, missionToPlan } from './missions';
import { fogMiz } from './fixtures/fogMission';
import { debriefReplay, REPLAY_START } from './fixtures/debriefReplay';
import { compareDebrief, defaultOffset, playedAs, replayUnits, sideWord, suggestMatches } from './debrief';
import { readDebrief } from './debriefModel';
import { acmiKills } from './acmiKills';
import { DatasetBuilder } from '../data/builder';
import { debriefOverlay, trackAt } from './debriefOverlay';
import { readPlan, type Plan } from './plan';
import type { PlanTask } from './tasks';

async function setup() {
  const plan = missionToPlan(await readMission('fog.miz', fogMiz()));
  const d = debriefReplay();
  const units = replayUnits(d);
  const offset = defaultOffset(d, -1);
  const m = suggestMatches(plan, units, offset);
  const fig = (label: string) => plan.figures.find((f) => f.label === label)!.id;
  return { plan, d, units, offset, m, fig };
}

describe('the replay laid over the plan', () => {
  it("reads the replay's units, leaves weapons out, and finds each plan unit by the mission's names", async () => {
    const { plan, d, units, offset, m, fig } = await setup();
    // The plan's 0:00 on the round's start (the loader may count the replay's clock from its first row).
    expect(offset).toBe(d.timeRange[0]);
    expect(offset === 0 || offset === REPLAY_START).toBe(true);
    expect(units.map((u) => u.pilot)).toEqual(['Viper 1-1', 'Viper 1-2', 'Red CAP 1']);
    expect(units[1].death).toBe(offset + 180);
    expect(m.units[fig('Viper 1-1')]).toMatch(/^Viper 1-1 /);
    expect(m.how[fig('Viper 1-2')]).toBe('unit');
    expect(m.units[fig('Red CAP 1')]).toMatch(/^Red CAP 1 /);
    // Units the round never had stay unmatched; nothing is matched twice.
    expect(m.units[fig('Reserve 1')]).toBeUndefined();
    expect(new Set(Object.values(m.units)).size).toBe(Object.values(m.units).length);
    // A pick by hand stays, and its unit is not given to anyone else.
    const hand = suggestMatches(plan, units, offset, { replay: 'x', offset, units: { [fig('Viper 1-1')]: units[1].key }, how: { [fig('Viper 1-1')]: 'hand' } });
    expect(hand.units[fig('Viper 1-1')]).toBe(units[1].key);
    expect(hand.units[fig('Viper 1-2')]).not.toBe(units[1].key);
  });

  it('by name whichever side the game gave them, and the other side is then the other plan team', async () => {
    const { plan, units, offset, fig } = await setup();
    // Planned as blue, played as red: only the lead has the name of its pilot, the others none that is known.
    const other = (team: string) => (sideWord(team) === 'blue' ? 'red' : sideWord(team) === 'red' ? 'blue' : team);
    const swapped = units.map((u) => ({ ...u, team: other(u.team), group: '' }));
    const nameless: Plan = { ...plan, mission: undefined, figures: plan.figures.filter((f) => f.label !== 'Reserve 1').map((f) => ({ ...f, label: f.label === 'Viper 1-1' ? f.label : '' })) };
    const m = suggestMatches(nameless, swapped, offset);
    expect(m.units[fig('Viper 1-1')]).toBe(units[0].key);
    expect(m.units[fig('Viper 1-2')]).toBe(units[1].key);
    expect(m.units[fig('Red CAP 1')]).toBe(units[2].key);
    // Who is the enemy follows too: planned as red, the two who played as blue.
    const lead = plan.figures.find((f) => f.id === fig('Viper 1-1'))!;
    const as = playedAs(nameless, swapped, [[lead, swapped[0]]]);
    expect(as.get(lead.team)).toBe('red');
    // Sides called something the plan does not know: nobody is ruled out by it.
    expect(playedAs(nameless, units.map((u) => ({ ...u, team: `side ${u.team}` })), []).get(lead.team)).toBe('');
  });

  it('by group and place where the names differ', async () => {
    const { plan, units, offset } = await setup();
    const renamed: Plan = { ...plan, figures: plan.figures.map((f) => ({ ...f, label: `${f.label} (renamed)` })) };
    const m = suggestMatches(renamed, units, offset);
    const fig = (label: string) => renamed.figures.find((f) => f.label === `${label} (renamed)`)!.id;
    expect(m.how[fig('Viper 1-1')]).toBe('group');
    expect(m.units[fig('Viper 1-1')]).toBe(units[0].key);
    expect(m.units[fig('Viper 1-2')]).toBe(units[1].key);
  });

  it('says per unit what went as planned and what did not, and which kind it was', async () => {
    const { plan, units, offset, m, fig } = await setup();
    const r = compareDebrief(plan, units, { replay: 'x', offset, units: m.units, how: m.how });
    const lead = r.units.find((u) => u.figure === fig('Viper 1-1'))!;
    // WP 1 on time, WP 2 forty seconds late though it could have made it: not followed.
    expect(lead.waypoints.map((w) => w.reached !== null)).toEqual([true, true]);
    expect(lead.findings.map((f) => f.code)).toEqual(['late']);
    expect(lead.findings[0].values.s).toBeGreaterThan(30);
    expect(lead.verdict).toBe('exec');
    // The wingman left the route first, broke the formation, then was lost: the first decides.
    const wing = r.units.find((u) => u.figure === fig('Viper 1-2'))!;
    expect(wing.findings.map((f) => f.code)).toEqual(['offRoute', 'formation', 'lostBy']);
    expect(wing.death?.t).toBe(180);
    expect(wing.death?.before).toBe(2);
    expect(wing.death?.off).toBeGreaterThan(5000);
    expect(wing.verdict).toBe('exec');
    expect(r.formations[0]).toMatchObject({ label: 'Viper 1', held: false });
    // Expected contact: the briefing's fighters were there; the loss was in that area.
    const migs = r.contacts.find((c) => /MiG/.test(c.label))!;
    expect(migs.enemy?.who).toBe('Red CAP 1');
    expect(migs.losses).toBe(1);
    expect(r.unexpected).toEqual([]);
    expect(r.steps[0].lost).toBe(1);
    expect(r.unmatched).toBe(0);
  });

  it("calls timing the unit could never make the plan's fault", async () => {
    const { plan, units, offset, m, fig } = await setup();
    // Twenty kilometres in twenty seconds: faster than an F-16 goes.
    const id = fig('Viper 1-1');
    const tight: Plan = { ...plan, arrows: plan.arrows.map((a) => (a.figure === id && a.style === 'move' ? { ...a, at: a.points.map((_, i) => (i === 2 ? 120 : (a.at?.[i] ?? null))) } : a)) };
    const r = compareDebrief(tight, units, { replay: 'x', offset, units: m.units, how: m.how });
    const lead = r.units.find((u) => u.figure === id)!;
    expect(lead.findings.map((f) => [f.kind, f.code])).toEqual([['plan', 'impossible']]);
    expect(lead.verdict).toBe('plan');
  });

  it('compares planned attacks with who died, and how close the attackers came', async () => {
    const { plan, units, offset, m, fig } = await setup();
    const tasks: PlanTask[] = [
      { id: 't1', kind: 'attack', team: 'red', figures: [fig('Red CAP 1')], step: 0, start: 100, target: fig('Viper 1-2') },
      { id: 't2', kind: 'intercept', team: 'blue', figures: [fig('Viper 1-1')], step: 0, start: 100, duration: 120, target: fig('Red CAP 1') },
      { id: 't3', kind: 'strike', team: 'blue', figures: [fig('Viper 1-1')], step: 0, start: 100, points: [{ x: -30000, y: 0, z: -30000 }], range: 2000 },
    ];
    const r = compareDebrief({ ...plan, tasks: [...(plan.tasks ?? []), ...tasks] }, units, { replay: 'x', offset, units: m.units, how: m.how });
    const e = (id: string) => r.engagements.find((x) => x.task === id)!;
    expect(e('t1').targets[0].died).toBe(180);
    expect(e('t1').verdict).toBe('ok');
    // The lead came within reach of the MiG and it lived: the data does not say why.
    expect(e('t2').verdict).toBe('unclear');
    expect(e('t2').closest).toBeLessThan(20000);
    // Nobody where the strike was planned: the plan's picture of the enemy was wrong.
    expect(e('t3').findings.map((f) => f.code)).toEqual(['noEnemyThere']);
    expect(e('t3').verdict).toBe('plan');
  });

  it("draws each matched unit's real track, simplified, and where it is at a moment", async () => {
    const { plan, units, offset, m, fig } = await setup();
    const deb = { replay: 'x', offset, units: m.units, how: m.how };
    const ov = debriefOverlay(plan, units, deb, compareDebrief(plan, units, deb));
    expect(ov.tracks.length).toBe(3);
    const lead = ov.tracks.find((tr) => tr.figure === fig('Viper 1-1'))!;
    // Straight legs need only their corners.
    expect(lead.t.length).toBeLessThan(units[0].t.length / 4);
    expect(trackAt(lead, 100)).toMatchObject({ x: 20000, z: 0 });
    const wing = ov.tracks.find((tr) => tr.figure === fig('Viper 1-2'))!;
    expect(wing.death).toBe(180);
    expect(wing.off.some((x) => x === 1)).toBe(true);
  });

  it("works out who shot whom from a raw Tacview recording's tracks, or takes the launcher it names", async () => {
    const { plan, units, offset, m, fig } = await setup();
    const wing = units.find((u) => u.pilot === 'Viper 1-2')!;
    expect(wing.killedBy).toMatch(/^Red CAP 1 /);
    expect(wing.killedHow).toBe('tracks');
    expect(units.find((u) => u.pilot === 'Red CAP 1')!.kills.map((k) => k.victim)).toEqual([wing.key]);
    const r = compareDebrief(plan, units, { replay: 'x', offset, units: m.units, how: m.how });
    const lost = r.units.find((u) => u.figure === fig('Viper 1-2'))!.findings.find((f) => f.code === 'lostBy');
    expect(lost?.values).toMatchObject({ who: 'Red CAP 1', tracks: 1 });
    const kills = acmiKills(debriefReplay(true))!;
    expect(kills.map((k) => [k.victim, k.by, k.named])).toEqual([[1, 2, true]]);
  });

  it('takes the killer an OCAP recording names', () => {
    const b = new DatasetBuilder();
    const rows = [
      { t: 0, p: 0, x: 0, ev: '', killer: '', victim: '' },
      { t: 0, p: 1, x: 100, ev: '', killer: '', victim: '' },
      { t: 5, p: 0, x: 10, ev: '', killer: '', victim: '' },
      { t: 5, p: 1, x: 90, ev: '', killer: '', victim: '' },
      { t: 10, p: 1, x: 90, ev: 'killed ← Smith (M4, 80 m)', killer: 'Smith', victim: 'Jones' },
      { t: 10, p: 0, x: 10, ev: 'kill → Jones (M4, 80 m)', killer: 'Smith', victim: 'Jones' },
    ];
    const col = (name: string, v: string[]) => {
      const labels = [...new Set(v)];
      return { name, kind: 'category' as const, data: Uint32Array.from(v, (x) => labels.indexOf(x)), categories: labels };
    };
    b.append({
      rows: rows.length,
      px: Float32Array.from(rows, (r) => r.x),
      py: new Float32Array(rows.length),
      pz: new Float32Array(rows.length),
      time: Float64Array.from(rows, (r) => r.t),
      timeIsAbsolute: false,
      yaw: null,
      pitch: null,
      personIds: Uint32Array.from(rows, (r) => r.p),
      personLabels: ['Smith', 'Jones'],
      teamIds: Uint32Array.from(rows, (r) => r.p),
      teamLabels: ['WEST', 'EAST'],
      sessionIds: null,
      sessionLabels: [],
      attrs: [col('Event', rows.map((r) => r.ev)), col('Killer', rows.map((r) => r.killer)), col('Victim', rows.map((r) => r.victim)), col('Player', ['Smith', 'Jones', 'Smith', 'Jones', 'Jones', 'Smith'])],
      rejected: 0,
      sourceName: 'synthetic.ocap.json',
    });
    const units = replayUnits(b.finish('ocap'));
    const jones = units.find((u) => u.key === 'Jones')!;
    expect(jones.death).not.toBeNull();
    expect([jones.killedBy, jones.killedHow]).toEqual(['Smith', 'recorded']);
    expect(units.find((u) => u.key === 'Smith')!.kills.map((k) => k.victim)).toEqual(['Jones']);
  });

  it('keeps the debrief with the plan', async () => {
    const { plan, offset, m } = await setup();
    const saved = readPlan(JSON.stringify({ ...plan, debrief: { replay: 'round.acmi', offset, units: m.units, how: m.how, tolerance: 500 } }));
    expect(saved.debrief).toEqual({ replay: 'round.acmi', offset, units: m.units, how: m.how, tolerance: 500 });
    expect(readDebrief({ replay: 3 })).toBeUndefined();
    expect(sideWord('Allies')).toBe('blue');
    expect(sideWord('OPFOR')).toBe('red');
  });
});
