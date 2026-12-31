import { describe, expect, it } from 'vitest';
import { aimOf } from '../figures/aim';
import { GEAR_UP_PLANE, gearUpRows } from '../figures/gearstate';
import { actionAt, actionsOf } from '../figures/personActions';
import { ACTION } from '../figures/personRig';
import { mountsSteps, type Mounts } from '../figures/mounts';
import { operatorLabel } from '../figures/tactical';
import { personMotions } from '../figures/personMotion';
import { oneRowADeath } from '../insights/cast/source';
import { deadSpan } from '../insights/maneuver/pass';
import { castsOf } from '../match/abilityHeat';
import { actionsAbout, clipActionsSteps } from '../match/clipActions';
import { statusAt, statusSteps } from '../match/statusSigns';
import { modifierSteps, togglesAt } from '../match/toggles';
import { replayUnits } from '../tactics/debrief';
import type { AttributeColumn, Dataset } from '../state/types';
import { aliveChart } from '../ui/chartsBar/alive';
import { rowAtTime, vehicleFieldText } from '../ui/replay/kindFields';
import { Loadouts } from '../ranges/loadout';
import { unitsOf, vehicleOf, type Unit } from '../ui/replay/units';
import { bodiesOf, bodyAt } from './bodies';
import { deadAt, deathsOf } from './deaths';
import { matchOfSession, matchOfSessions } from './matchRows';
import { saidRowsSteps } from './saidRows';
import { showTeamsOf } from './sessionTeams';
import type { SliceJob } from './slices';

/** Two matches loaded together, both from second 0: Bramblewick (0) plays in both, Oskarine (1) in the first, Thistle (2) in the second. */
interface Row {
  t: number;
  p: number;
  m: number;
  event?: string;
  text?: string;
  other?: string;
  alive?: number;
}

const DEAD_B = [20, 50];
function rows(extra: Row[] = []): Row[] {
  const out: Row[] = [];
  for (let t = 0; t < 100; t++) {
    for (const [p, m] of [[0, 0], [1, 0], [0, 1], [2, 1]]) {
      const dead = (p === 0 && m === 1 && t >= DEAD_B[0] && t < DEAD_B[1]) || (p === 0 && m === 0 && t >= 70);
      out.push({ t: t + 0.1 * m, p, m, alive: dead ? 0 : 1 });
    }
  }
  return [...out, ...extra].sort((a, b) => a.t - b.t);
}

function table(list: Row[]): Dataset {
  const words = (name: string, w: string[]) => {
    const categories = [...new Set(['', ...w])];
    return { name, kind: 'category', categories, min: 0, max: categories.length - 1, data: Uint32Array.from(w.map((x) => categories.indexOf(x))) };
  };
  const n = list.length;
  return {
    id: 'two', name: 'two', count: n, timeSorted: true, timeRange: [0, 100],
    px: Float32Array.from(list, (r) => r.t + 1000 * r.m), py: new Float32Array(n), pz: Float32Array.from(list, (r) => r.p * 10),
    bounds: { minX: 0, minY: 0, minZ: 0, maxX: 1100, maxY: 1, maxZ: 20 },
    time: Float32Array.from(list, (r) => r.t), lifetime: null, yaw: null, pitch: null, personShared: null,
    personId: Uint32Array.from(list, (r) => r.p), personLabels: ['Bramblewick', 'Oskarine', 'Thistle'],
    teamId: Uint16Array.from(list, (r) => (r.p === 0 ? 0 : 1)), teamLabels: ['Lanterns', 'Herons'],
    sessionId: Uint32Array.from(list, (r) => r.m), sessionLabels: ['a', 'b'], sessionStart: Float32Array.of(0, 0.1), sessionEnd: Float32Array.of(99, 99.1),
    attrs: [
      words('event', list.map((r) => r.event ?? 'position')), words('text', list.map((r) => r.text ?? '')), words('other', list.map((r) => r.other ?? '')),
      { name: 'alive', kind: 'number', min: 0, max: 1, data: Float32Array.from(list, (r) => r.alive ?? NaN) },
    ],
  } as unknown as Dataset;
}

function words2(w: string[]): AttributeColumn {
  const categories = [...new Set(['', ...w])];
  return { name: 'vehicle', kind: 'category', categories, min: 0, max: categories.length - 1, data: Uint32Array.from(w.map((x) => categories.indexOf(x))) };
}

function all<T>(g: SliceJob<T>): T {
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}

describe('a player of two matches loaded together', () => {
  it('is dead in the match they died in, and alive in the other', () => {
    const d = table(rows());
    const e = deathsOf(d);
    expect([deadAt(e, 0, 30, 0), deadAt(e, 0, 30, 1), deadAt(e, 0, 80, 0), deadAt(e, 0, 80, 1)]).toEqual([false, true, true, false]);
    const b = bodiesOf(d);
    expect([bodyAt(b, 0, 21, 0), bodyAt(b, 0, 21, 1), bodyAt(b, 0, 71, 0)]).toEqual([0, 1, 1]);
  });

  it('is counted alive by the match shown', () => {
    const d = table(rows());
    const unit = (p: number): Unit => ({ key: d.personLabels[p], name: d.personLabels[p], kind: 'player', team: p ? 1 : 0, persons: [p], spans: [[0, 100]] }) as unknown as Unit;
    const at = (session: number, t: number) => aliveChart(d, [unit(0), unit(session + 1)], deathsOf(d), session)!.values[0][Math.floor((t / 99) * 80)];
    expect([at(0, 30), at(0, 80), at(1, 30), at(1, 80)]).toEqual([1, 0, 0, 1]);
  });

  it('keeps every death, where they die in both within one death', () => {
    const d = table(rows([{ t: 70, p: 0, m: 0, event: 'death' }, { t: 72, p: 0, m: 1, event: 'death' }].map((r) => ({ ...r, alive: 0 }))));
    const deaths = Array.from({ length: d.count }, (_, r) => r).filter((r) => d.attrs[0].categories![d.attrs[0].data[r]] === 'death');
    expect(oneRowADeath(d, deaths, () => false)).toHaveLength(2);
  });

  it('dies in the debrief when they did in that match', () => {
    const d = table(rows());
    const died = (session: number) => replayUnits(d, session).find((u) => u.key === 'Bramblewick')!.death;
    expect(died(0)).toBeCloseTo(70, 1);
    expect(died(1)).toBeCloseTo(20.1, 1);
  });

  it('drives, in the lists and on the card, the vehicle of the match shown', () => {
    const d = table(rows());
    d.attrs.push(words2(Array.from({ length: d.count }, (_, r) => (d.personId![r] ? 'Heron barge' : d.sessionId![r] ? 'Lantern sloop' : 'Copper cutter'))));
    d.personTeam = Uint16Array.of(0, 1, 1);
    d.personSlot = Uint16Array.of(0, 0, 1);
    d.teamSizes = Uint32Array.of(1, 2) as unknown as Dataset['teamSizes'];
    const me = () => unitsOf(d).byKey.get('#0')!;
    const says = (session: number) => {
      showTeamsOf(d, session);
      return [vehicleOf(me(), 0), me().vehicle];
    };
    expect([says(-1), says(1), says(0), says(1), says(-1)]).toEqual(['Copper cutter', 'Lantern sloop', 'Copper cutter', 'Lantern sloop', 'Copper cutter'].map((v) => [v, v]));
  });

  it('carries the weapons of the match shown only', () => {
    const d = table(rows([{ t: 10, p: 0, m: 0, event: 'shot', other: 'harpoon' }, { t: 10, p: 0, m: 1, event: 'shot', other: 'mortar' }]));
    d.attrs[2].name = 'weapon';
    const l = new Loadouts();
    while (l.step(d));
    expect([l.of(0, 0), l.of(0, 1), l.of(1, 0)]).toEqual([['harpoon'], ['mortar'], []]);
  });

  it('does only what they do in the match shown', () => {
    const d = table(rows([
      { t: 10, p: 0, m: 1, event: 'reload' }, { t: 10.2, p: 0, m: 1, event: 'attack' },
      { t: 12, p: 0, m: 1, event: 'status', text: 'stunned' }, { t: 14, p: 0, m: 1, event: 'status_end', text: 'stunned' },
      { t: 12, p: 0, m: 1, event: 'modifier', text: 'modifier_lamp' },
    ]));
    const a = actionsOf(d);
    expect([actionAt(a, 0, 10.3, 0)[0], actionAt(a, 0, 10.3, 1)[0]]).toEqual([0, ACTION.fire]);
    const s = all(statusSteps(d)).get(0);
    expect([statusAt(s, 13, 0), statusAt(s, 13, 1)]).toEqual([[], ['stunned']]);
    const mods = all(modifierSteps(d)).get(0);
    const lamp = d.attrs[1].categories!.map((c) => (c === 'modifier_lamp' ? 'lamp' : ''));
    expect([togglesAt(mods, lamp, 13, 0), togglesAt(mods, lamp, 13, 1)]).toEqual([[], [{ ability: 'lamp', on: true }]]);
    const clips = all(clipActionsSteps(d, () => null)).get(0);
    expect([actionsAbout(clips, 11, 0).length, actionsAbout(clips, 11, 1).map((x) => x.kind)]).toEqual([0, ['attack', 'stun']]);
  });

  it('hit with an ability what it hit in that match', () => {
    const d = table(rows([
      { t: 10, p: 0, m: 0, event: 'ability', text: 'ember_ring' },
      { t: 11, p: 0, m: 1, event: 'ability', text: 'ember_ring' }, { t: 11.5, p: 0, m: 1, event: 'damage', text: 'ember_ring', other: 'hero_thistle' },
    ]));
    expect(castsOf(d).map((c) => c.hit)).toEqual(['none', 'hero']);
  });

  it('has that match\'s shots and rows on their card', () => {
    const d = table(rows([10, 11, 12].map((t) => ({ t, p: 0, m: 1, event: 'fire' })).concat([{ t: 10, p: 0, m: 0, event: 'fire' }])));
    const shots = (match: number) => vehicleFieldText({ d, person: 0, time: 40, match, hull: () => NaN, heading: String, angle: String }, 'shots');
    expect([shots(0), shots(1)]).toEqual(['1', '3']);
    expect([0, 1].map((m) => d.sessionId![rowAtTime(d, 0, 40.5, m)])).toEqual([0, 1]);
    // Their figure's movement: its path is one match's.
    const path = personMotions(d, 0)!.everyRowOf(0);
    if (path) expect(Array.from({ length: path.to - path.from }, (_, i) => d.sessionId![path.rows[path.from + i]]).every((s) => s === 0)).toBe(true);
  });

  it('turns their turret as it was in the match shown, also after they died in the other', () => {
    const d = table(rows());
    const turretYaw = Float32Array.from({ length: d.count }, (_, r) => (d.sessionId![r] ? 90 : 0));
    const tanks = { ...d, yaw: new Float32Array(d.count), attrs: [...d.attrs, { name: 'turretYaw', kind: 'number', min: 0, max: 90, data: turretYaw }] } as unknown as Dataset;
    const aim = aimOf(tanks)!;
    const yaw = (t: number, m: number) => Math.round((aim.at(rowAtTime(tanks, 0, t, m), t, { yaw: NaN, pitch: NaN }).yaw * 180) / Math.PI);
    expect([yaw(10.05, 0), yaw(10.15, 1), yaw(80.05, 0), yaw(80.15, 1)]).toEqual([0, 90, 0, 90]);
  });

  it('flies as fast as in one match, not from one to the other', () => {
    // 30 m/s at 100 m: slow and low, the wheels are down; the other match is 1000 km away.
    const list = rows().filter((r) => r.p === 0);
    const d = table(list);
    const plane = { ...d, px: Float32Array.from(list, (r) => 30 * r.t + 1e6 * r.m), attrs: [...d.attrs, { name: 'agl', kind: 'number', min: 100, max: 100, data: new Float32Array(d.count).fill(100) }] } as unknown as Dataset;
    let up = gearUpRows(plane);
    for (let i = 0; up === undefined && i < 1000; i++) up = gearUpRows(plane);
    expect([...up!].filter((g) => g & GEAR_UP_PLANE)).toHaveLength(0);
  });

  it('turns their ship\'s guns by the rows of the match shown', () => {
    const d = table(rows([[10, 0], [30, 0], [10.1, 1], [30.1, 1]].map(([t, m]) => ({ t, p: 0, m, event: 'turret' })).concat([{ t: 20, p: 0, m: 1, event: 'gunfire' }])));
    const is = (name: string) => (r: number) => d.attrs[0].categories![d.attrs[0].data[r]] === name;
    const of = (r: number) => (is('turret')(r) || is('gunfire')(r) ? 0 : NaN);
    const column = (name: string, at: (r: number) => number) => ({ name, kind: 'number', min: 0, max: 1, data: Float32Array.from({ length: d.count }, (_, r) => at(r)) });
    const ship = { ...d, attrs: [...d.attrs, column('gunId', of), column('turretYaw', (r) => (is('turret')(r) ? d.sessionId![r] : NaN))] } as unknown as Dataset;
    const g = all(mountsSteps(ship) as SliceJob<Mounts | null>)!;
    const now = { yaw: NaN, pitch: NaN };
    const row = (m: number) => rowAtTime(ship, 0, 20.5, m);
    const yaw = (m: number) => (g.at(g.whose(row(m)), g.keys(0)[0], 20.5, now) ? now.yaw : NaN);
    expect([yaw(0), yaw(1)]).toEqual([0, 1]);
    expect([0, 1].map((m) => g.sinceShot(g.whose(row(m)), g.keys(0)[0], 20.5))).toEqual([Infinity, 0.5]);
  });

  it('is in the vehicle the match names, where a row names none', () => {
    // The row before it in time is the other match's.
    const d = table(rows([{ t: 1.15, p: 0, m: 0, event: 'hit' }]));
    const vehicle = words2(Array.from({ length: d.count }, (_, r) => (d.attrs[0].categories![d.attrs[0].data[r]] === 'hit' ? '' : d.sessionId![r] ? 'lantern cart' : 'heron barge')));
    const at = [...d.time!].findIndex((t, r) => t > 1.14 && t < 1.16 && !d.sessionId![r]);
    expect(vehicle.categories![vehicle.data[all(saidRowsSteps(d, [vehicle]))![at]]]).toBe('heron barge');
  });

  it('plays the operator picked in the match, before their first row of it too', () => {
    // In the second match from second 30 on: nobody is another match's operator until then.
    const d = table(rows().filter((r) => r.m === 0 || r.t >= 30));
    d.attrs.push({ ...words2(Array.from({ length: d.count }, (_, r) => (d.sessionId![r] ? 'Lamplighter' : 'Ferryman'))), name: 'operator' }, { ...words2(Array(d.count).fill('soldier')), name: 'pawn' });
    expect([10, 40].map((t) => [0, 1].map((m) => operatorLabel(d, 0, t, m)))).toEqual([['Ferryman', 'Lamplighter'], ['Ferryman', 'Lamplighter']]);
    // Never in the second.
    expect(operatorLabel(d, 1, 10, 1)).toBe('');
  });

  it('counts each match\'s deaths in the movement analysis', () => {
    const d = table(rows());
    const e = deathsOf(d);
    const dead = { start: e.start, from: e.from, to: e.to, match: e.match, bySession: matchOfSessions(d)! };
    expect([deadSpan(dead, 0, 30, 0), deadSpan(dead, 0, 80, 1)]).toEqual([-1, -1]);
    expect([deadSpan(dead, 0, 30, 1), deadSpan(dead, 0, 80, 0)].every((k) => k >= 0)).toBe(true);
  });

  it('finds the match of a session, and none where there is one', () => {
    const d = table(rows());
    expect([matchOfSession(d, 1), matchOfSession(d, -1)]).toEqual([1, -1]);
    // A session without rows is of none.
    expect(matchOfSession(table(rows().filter((r) => r.m === 0)), 1)).toBe(-1);
    const one = { ...d, sessionId: null, sessionLabels: [] } as unknown as Dataset;
    expect(matchOfSession(one, 0)).toBe(-1);
  });
});
