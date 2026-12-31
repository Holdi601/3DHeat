/** A finding of the team debrief as a plain sentence. */

import { list, num, t } from '../../i18n';
import type { TeamDone } from '../../teamwork/client';
import type { Label } from '../../teamwork/lines';
import { roomNumbers } from '../../teamwork/paint';
import type { Finding } from '../../teamwork/types';
import { sayRoomFinding } from './sayRooms';

const secs = (x: number): string => num(x, x < 10 ? 1 : 0);

/** A side by its name, one that is only a number as "Team 1". */
export const sideName = (done: Pick<TeamDone, 'sides'>, side: number): string => {
  const s = (done.sides[side] ?? '').trim();
  return /^\d+$/.test(s) ? t('replay.team', { n: s }) : s;
};

export function sayFinding(done: Pick<TeamDone, 'people' | 'report'>, f: Finding): string {
  const name = (p: number | undefined) => (p === undefined || p < 0 ? t('teamwork.someone') : done.people[p]?.name || t('teamwork.someone'));
  const [a, b, c] = f.people;
  const x = f.facts;
  const at = done.report.doors.findIndex((d) => d.name === x.door) + 1;
  const door = t(x.source === 'shape' ? 'teamwork.opening' : 'teamwork.door', { n: at });
  const n = (k: string) => Number(x[k] ?? 0);
  switch (f.kind) {
    case 'entry': {
      const ways = String(x.ways).split(',');
      const who = f.people.map((p, i) => t('teamwork.say.way', { name: name(p), way: ways[i] ?? 'straight' }));
      return f.people.length === 1 ? t('teamwork.say.entryOne', { door, who: who[0] }) : t('teamwork.say.entry', { door, who: list(who, 'unit'), secs: secs(n('span')) });
    }
    case 'entryGap':
      return t('teamwork.say.entryGap', { door, first: name(a), second: name(b), secs: secs(n('gap')) });
    case 'alone':
      return t('teamwork.say.alone', { door, name: name(a), secs: secs(n('gap')) });
    case 'openAngle': {
      const base = t('teamwork.say.openAngle', { door, where: String(x.where), depth: num(n('depth'), 0) });
      // -1 nobody in ten seconds; -2 the round was over before that.
      const after = n('open') === -2 ? '' : n('open') < 0 ? t('teamwork.say.openLong') : t('teamwork.say.openFor', { secs: secs(n('open')) });
      return [base, n('inside') > 0 ? t('teamwork.say.openFoe', { name: name(n('foe')) }) : '', after].filter(Boolean).join(' ');
    }
    case 'allCovered':
      return t('teamwork.say.allCovered', { door, count: f.people.length });
    case 'sameSide':
      return t('teamwork.say.sameSide', { door, first: name(a), second: name(b), way: String(x.went) });
    case 'doorway':
      return t('teamwork.say.doorway', { door, name: name(a), secs: secs(n('secs')) });
    case 'firstShot': {
      const who = { name: name(a), foe: name(b), secs: secs(Math.max(0, n('took'))) };
      const said = n('took') < -1 ? t('teamwork.say.firstShotUnsure', who) : n('took') < 0 ? t('teamwork.say.firstShotLong', who) : t('teamwork.say.firstShot', who);
      return `${said}${n('hit') ? ` ${t('teamwork.say.firstHit')}` : ''}${n('before') ? ` ${t('teamwork.say.theyFirst', { foe: name(b) })}` : ''}`;
    }
    case 'crossfire':
      return t('teamwork.say.crossfire', { first: name(a), second: name(b), foe: name(c) });
    case 'muzzle':
      return t('teamwork.say.muzzle', { name: name(a), mate: name(b), secs: secs(n('secs')), count: n('times') });
    case 'shotAcross':
      return t('teamwork.say.shotAcross', { name: name(a), mate: name(b) });
    case 'roeSurrendered':
      return t('teamwork.say.roeSurrendered', { name: name(a), other: name(b), what: String(x.what), secs: secs(n('since')) });
    case 'roeCuffed':
      return t('teamwork.say.roeCuffed', { name: name(a), other: name(b), what: String(x.what) });
    case 'roeCivilian':
      return t('teamwork.say.roeCivilian', { name: name(a), other: name(b), what: String(x.what) });
    case 'trade':
      return t('teamwork.say.trade', { name: name(a), mate: name(b), foe: name(c), secs: secs(n('secs')) });
    case 'untraded':
      return t('teamwork.say.untraded', { mate: name(a), near: name(b), foe: name(c), dist: num(n('near'), 0) });
    default: {
      const room = (id: number) => { const r = roomNumbers(done.report).get(id); return r === undefined ? t('teamwork.roomOther') : t('teamwork.roomIn', { n: r }); };
      return sayRoomFinding(f, name, door, room) ?? '';
    }
  }
}

/** The names of a finding's door and room, where they stand in the level: the sentence says the same ones. */
export function labelsOf(done: Pick<TeamDone, 'report'>, f: Finding): Label[] {
  const { doors, plan } = done.report;
  const out: Label[] = [];
  const at = doors.findIndex((d) => d.name === f.facts.door);
  if (at >= 0) out.push({ at: [doors[at].at[0], doors[at].at[1] + 2.2, doors[at].at[2]], text: t(doors[at].source === 'shape' ? 'teamwork.opening' : 'teamwork.door', { n: at + 1 }) });
  const room = f.facts.room === undefined ? undefined : plan?.rooms[Number(f.facts.room)];
  const n = room && roomNumbers(done.report).get(room.id);
  if (room && n) out.push({ at: [room.at[0], room.at[1] + 0.1, room.at[2]], text: t('teamwork.room', { n }) });
  return out;
}

/** A finding's further numbers, each with its words. */
export function numbersOf(f: Finding): [string, string][] {
  return f.numbers.filter(([, v]) => Number.isFinite(v)).map(([key, v, unit]) => {
    const [k, i] = key.split(':');
    return [t(`teamwork.num.${k}`, { n: i ?? '' }), `${num(v, unit === 'n' || unit === 'deg' ? 0 : 1)} ${unit === 'n' ? '%' : unit === 'deg' ? '°' : unit === 'm2' ? 'm²' : unit}`];
  });
}
