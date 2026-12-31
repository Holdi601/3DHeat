import { describe, expect, it } from 'vitest';
import { matchIdsOf } from '../data/matchRows';
import { damageCountOf, viewOf } from '../ui/damage/DamagePanel';
import { damageOfMatch } from './ofMatch';
import { damageLogOf } from './read';
import { dataset, person, type Row } from './testRows';

/**
 * Two matches loaded together, on one clock. Pat is in both: in a tank_a in the first, where they are hit at 30 s, and
 * in a tank_b in the second, where they die at 30 s of a fire that began with the same number as one in the first.
 */
const rows: Row[] = [
  { time: 0, match: 'm1', event: 'position', who: 'Pat', player: 'Pat', Vehicle: 'tank_a' },
  { time: 0, match: 'm2', event: 'position', who: 'Pat', player: 'Pat', Vehicle: 'tank_b' },
  { time: 0, match: 'm1', event: 'position', who: 'Max', player: 'Max', Vehicle: 'tank_c' },
  { time: 0, match: 'm2', event: 'position', who: 'Max', player: 'Max', Vehicle: 'tank_d' },
  { time: 20, match: 'm1', event: 'fire_on', who: 'Pat', player: 'Pat', Vehicle: 'tank_a', fireId: '1' },
  { time: 25, match: 'm2', event: 'fire_on', who: 'Pat', player: 'Pat', Vehicle: 'tank_b', fireId: '1' },
  { time: 28, match: 'm1', event: 'fire_off', who: 'Pat', player: 'Pat', Vehicle: 'tank_a', fireId: '1' },
  { time: 29.5, match: 'm1', event: 'hurt', who: 'Pat', player: 'Pat', Vehicle: 'tank_a', damage: 50, health: 100, other: 'Max' },
  { time: 30, match: 'm2', event: 'death', who: 'Pat', player: 'Pat', Vehicle: 'tank_b', other: 'Max', weapon: 'gun' },
  { time: 40, match: 'm2', event: 'hurt', who: 'Max', player: 'Max', Vehicle: 'tank_d', damage: 70, health: 30, other: 'Pat' },
  { time: 60, match: 'm1', event: 'position', who: 'Pat', player: 'Pat', Vehicle: 'tank_a' },
];
const d = dataset(rows);
const log = damageLogOf(d);
const pat = person(d, 'Pat');
const max = person(d, 'Max');
const unit = { persons: [pat], spans: [[0, 60]] as [number, number][] };
const [m1, m2] = [matchIdsOf(d).at(0), matchIdsOf(d).at(1)];

describe('the damage of a player of two matches', () => {
  it('is read match by match', () => {
    const taken = log.byVictim.get(pat)!.map((i) => log.events.at(i));
    const hurt = taken.find((e) => e.kind === 'impact' && e.match === 'm1')!;
    // Not the hit that killed them in the other match a moment later.
    expect(hurt.result).toBe('damage');
    expect(taken.filter((e) => e.result === 'kill').map((e) => e.match)).toEqual(['m2']);
    expect(taken.filter((e) => e.kind === 'fire').map((e) => [e.match, e.time, e.end])).toEqual([['m1', 20, 28], ['m2', 25, 30]]);
    // In what they and the other sat in that match.
    expect(hurt.attackerVehicle).toBe('tank_c');
    const dealt = log.byAttacker.get(pat)!.map((i) => log.events.at(i));
    expect(dealt.map((e) => [e.match, e.attackerVehicle, e.victimPerson])).toEqual([['m2', 'tank_b', max]]);
  });

  it('is that of the match on show, on the card and in the panel', () => {
    const [one, two] = [damageOfMatch(d, log, m1), damageOfMatch(d, log, m2)];
    expect(damageOfMatch(d, log, -1)).toBe(log);
    expect(viewOf(one, unit, 'taken', 'unit').events.map((e) => e.time)).toEqual([20, 29.5]);
    expect(viewOf(one, unit, 'taken', 'unit').notes).toEqual([]);
    expect(viewOf(two, unit, 'taken', 'unit').notes.map((n) => n.what)).toEqual(['death']);
    expect(viewOf(one, unit, 'dealt', 'unit').events).toEqual([]);
    expect(damageCountOf(two, { persons: [pat] } as never)).toBe(2);
    for (const l of [one, two]) for (const [row, i] of l.byRow) expect(l.events.at(i).row).toBe(row);
  });

  it('of every unit of the type is what that type took, not its players in another', () => {
    const v = viewOf(damageOfMatch(d, log, m1), unit, 'taken', 'type', log);
    expect(v.events.map((e) => [e.match, e.victimVehicle])).toEqual([['m1', 'tank_a'], ['m1', 'tank_a']]);
    expect(v.notes).toEqual([]);
  });
});

describe('a long list of what happened', () => {
  it('stays round the playhead, also past its last line', async () => {
    const { roundNow } = await import('../ui/damage/DamagePanel');
    const lines = Array.from({ length: 1000 }, (_, i) => ({ time: i }));
    const span = (now: number) => {
      const l = roundNow(lines, now);
      return [l[0].time, l.length, l[l.length - 1].time];
    };
    expect(span(0)).toEqual([0, 400, 399]);
    expect(span(499)).toEqual([300, 400, 699]);
    expect(span(998)).toEqual([600, 400, 999]);
    // The match is over: the last lines, not the first ones again.
    expect(span(1500)).toEqual([600, 400, 999]);
  });
});
