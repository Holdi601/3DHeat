import { beforeAll, describe, expect, it } from 'vitest';
import { setLanguage } from '../../i18n';
import type { Door, Finding, FindingKind, TeamReport } from '../../teamwork/types';
import { framing } from './shown';
import { sayRoom } from './RoomList';
import { numbersOf, sayFinding, sideName } from './say';

const door = { name: 'BP_Door_7', source: 'level' } as Door;
const done = { people: ['Ann', 'Ben', 'Cid'].map((name) => ({ name, side: 0, role: 'team' as const })), report: { doors: [door], rooms: [{ round: 0, t: 4, room: 3 }], watch: [] as unknown } as TeamReport };
const f = (kind: FindingKind, facts: Finding['facts'] = {}, people = [0, 1, 2]): Finding => ({ id: 'x', kind, tone: 'look', round: 0, t: 0, t0: 0, t1: 0, side: 0, people, facts: { door: 'BP_Door_7', source: 'level', ...facts }, numbers: [], marks: [], at: [0, 0, 0], weight: 1 });
const ALL: [FindingKind, Finding['facts']][] = [
  ['entry', { ways: 'left,right,straight', span: 2 }],
  ['entryGap', { gap: 3 }],
  ['alone', { gap: 8 }],
  ['openAngle', { where: 'left', depth: 4, open: -1, inside: 1, foe: 2 }],
  ['allCovered', {}],
  ['sameSide', { went: 'left' }],
  ['doorway', { secs: 2 }],
  ['firstShot', { took: 0.4, hit: 1, before: 1 }],
  ['crossfire', {}],
  ['muzzle', { secs: 1, times: 3 }],
  ['shotAcross', {}],
  ['roeSurrendered', { what: 'killed', since: 5 }],
  ['roeCuffed', { what: 'hit' }],
  ['roeCivilian', { what: 'shot' }],
  ['trade', { secs: 2 }],
  ['untraded', { near: 4 }],
  ['openDoor', { room: 3, count: 2, secs: 8, came: 1, foe: 1 }],
  ['openDoor', { room: 3, count: 1, secs: 8, foe: 1 }],
  ['openDoor', { room: 9, count: 1, secs: 8, shut: 1 }],
  ['unseen', { room: 3, area: 12, inside: 1 }],
  ['held', { secs: 9 }],
  ['held', { secs: 9, came: 1 }],
  ['heldLeft', { secs: 9 }],
  ['apart', { secs: 20, near: 14 }],
  ['cuffed', { secs: 7, sure: 1 }],
  ['cuffed', { secs: 7, sure: 0 }],
  ['notCuffed', {}],
  ['unguarded', { gone: 5 }],
  ['roeLowered', { what: 'down', away: 1 }],
];
/** Those that name no Ann: told of the room, the door or the one who gave up. */
const NOT_HER = new Set<FindingKind>(['allCovered', 'openAngle', 'openDoor', 'unseen', 'notCuffed', 'unguarded']);

describe('what the debrief says', () => {
  beforeAll(() => setLanguage('en'));
  it('says every kind in both languages as a whole sentence, the door by a number and not its file name', async () => {
    for (const lang of ['en', 'de']) {
      await setLanguage(lang);
      for (const [kind, facts] of ALL) {
        const s = sayFinding(done, f(kind, facts));
        expect(s, kind).toMatch(/\.$/);
        expect(s, kind).toContain(NOT_HER.has(kind) ? '' : 'Ann');
        expect(s, kind).not.toMatch(/BP_|teamwork\.|\{|NaN|undefined/);
      }
    }
    await setLanguage('en');
  });

  it('names the order, the way each went and who stood in the open angle', () => {
    expect(sayFinding(done, f('entry', { ways: 'left,right,straight', span: 2 }))).toMatch(/Ann \(left\).*Ben \(right\).*Cid \(straight on\)/);
    expect(sayFinding(done, f('openAngle', { where: 'right', depth: 4, open: 3, inside: 1, foe: 2 }))).toMatch(/to the right.*Cid was standing there.*after 3/);
    // The round was over before ten seconds were: nothing is said of them.
    const [ten, over] = [-1, -2].map((open) => sayFinding(done, f('openAngle', { where: 'right', depth: 4, open, inside: 0 })));
    expect(ten).toContain('Nobody looked there for 10 s.');
    expect(over).toBe(ten.replace(' Nobody looked there for 10 s.', ''));
  });

  it('gives the folded numbers their words and units', () => {
    expect(numbersOf({ ...f('entry'), numbers: [['gap:2:left', 1.25, 's'], ['looked', 80, 'n']] }).map((x) => x.join(' '))).toEqual(['Seconds before number 2 1.3 s', 'Part of the room looked at 80 %']);
  });

  it('looks down over all that is drawn, the level cut above the heads', () => {
    const v = framing({ ...f('entry'), at: [0, 0, 0], marks: [{ kind: 'door', a: [-0.5, 0, 0], b: [0.5, 0, 0] }, { kind: 'path', person: 0, points: [[0, 0.1, 0], [0, 0.1, -6]] }] });
    expect(v.at[2]).toBeCloseTo(-3);
    expect(v.heading[1]).toBeCloseTo(-1);
    expect(v.cut).toBeCloseTo(2.2);
    expect(v.dist).toBe(8);
  });
});

describe('the rooms', () => {
  const l = { round: 0, side: 0, room: 3, nth: 1, t: 4, t1: 9, door: 0, people: [0, 1, 2], came: [4, 4.8, 6], clear: 3.2, seen: 1, findings: [] };
  it('says who came after whom and when all of it had been looked at', async () => {
    await setLanguage('en');
    expect(sayRoom(done, l)).toEqual({ who: 'Ann went in first, then Ben (0.8 s later), Cid (2.0 s later).', looked: 'Looked over after 3.2 s.' });
    expect(sayRoom(done, { ...l, came: [4, 5, 60], clear: 0 })).toEqual({ who: 'Ann went in first, then Ben (1.0 s later). Later also Cid.', looked: 'It had been looked over from outside already.' });
    expect(sayRoom(done, { ...l, people: [1], came: [4], clear: -1, seen: 0.4 })).toEqual({ who: 'Ben went in alone.', looked: 'Only 40 % of the floor was ever looked at.' });
  });
  it('a room is called by its number, one nobody went into is not', () => {
    expect(sayFinding(done, f('unseen', { room: 3, area: 12 }))).toBe('12 m² of room 1 were never looked at by anybody.');
    expect(sayFinding(done, f('openDoor', { room: 9, count: 1, secs: 8 }))).toMatch(/^Somebody was in a room and nobody watched door 1 for 8/);
  });
  it('a side that is only a number is called a team', () => {
    expect([sideName({ sides: ['1', 'CT'] }, 0), sideName({ sides: ['1', 'CT'] }, 1)]).toEqual(['Team 1', 'CT']);
  });
  it('squares of floor are in the picture too', () => {
    const v = framing({ ...f('unseen'), marks: [{ kind: 'floor', nodes: [1], box: [[2, 0, 2], [12, 0, 4]], tone: 'look' }] });
    expect(v.at[0]).toBe(7);
    expect(v.dist).toBeGreaterThan(10);
  });
});
