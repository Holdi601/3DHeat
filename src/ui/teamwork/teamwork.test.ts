import { beforeAll, describe, expect, it } from 'vitest';
import { setLanguage } from '../../i18n';
import type { Door, Finding, FindingKind, TeamReport } from '../../teamwork/types';
import { framing } from './go';
import { numbersOf, sayFinding } from './say';

const door = { name: 'BP_Door_7', source: 'level' } as Door;
const done = { people: ['Ann', 'Ben', 'Cid'].map((name) => ({ name, side: 0, role: 'team' as const })), report: { doors: [door] } as TeamReport };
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
];

describe('what the debrief says', () => {
  beforeAll(() => setLanguage('en'));
  it('says every kind in both languages as a whole sentence, the door by a number and not its file name', async () => {
    for (const lang of ['en', 'de']) {
      await setLanguage(lang);
      for (const [kind, facts] of ALL) {
        const s = sayFinding(done, f(kind, facts));
        expect(s, kind).toMatch(/\.$/);
        expect(s, kind).toContain('Ann'.slice(0, kind === 'allCovered' || kind === 'openAngle' ? 0 : 3));
        expect(s, kind).not.toMatch(/BP_|teamwork\.|\{|NaN|undefined/);
      }
    }
    await setLanguage('en');
  });

  it('names the order, the way each went and who stood in the open angle', () => {
    expect(sayFinding(done, f('entry', { ways: 'left,right,straight', span: 2 }))).toMatch(/Ann \(left\).*Ben \(right\).*Cid \(straight on\)/);
    expect(sayFinding(done, f('openAngle', { where: 'right', depth: 4, open: 3, inside: 1, foe: 2 }))).toMatch(/to the right.*Cid was standing there.*after 3/);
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
