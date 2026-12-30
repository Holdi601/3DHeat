/** The findings about rooms, doorways and those who gave up (`teamwork/rooms.ts`) as plain sentences. */

import { num, t } from '../../i18n';
import type { Finding, FindingKind } from '../../teamwork/types';

const secs = (x: number): string => num(x, x < 10 ? 1 : 0);

/** The sentence, or null for a finding of another kind. `room` is the number of a room of the plan. */
export function sayRoomFinding(f: Finding, name: (p: number | undefined) => string, door: string, room: (id: number) => string): string | null {
  const [a, b] = f.people;
  const x = f.facts;
  const n = (k: string) => Number(x[k] ?? 0);
  const say: Partial<Record<FindingKind, () => string>> = {
    openDoor: () =>
      [
        t('teamwork.say.openDoor', { door, room: room(n('room')), count: n('count'), secs: secs(n('secs')) }),
        n('came') ? t('teamwork.say.openDoorCame', { foe: name(b) }) : n('foe') ? t('teamwork.say.openDoorFoe', { foe: name(b) }) : n('shut') ? t('teamwork.say.openDoorShut') : '',
      ].filter(Boolean).join(' '),
    unseen: () => `${t('teamwork.say.unseen', { room: room(n('room')), area: num(n('area'), 0) })}${n('inside') ? ` ${t('teamwork.say.unseenFoe', { foe: name(b) })}` : ''}`,
    held: () => (n('came') ? t('teamwork.say.heldCame', { name: name(a), door, foe: name(b), secs: secs(n('secs')) }) : t('teamwork.say.held', { name: name(a), door, secs: secs(n('secs')) })),
    heldLeft: () => t('teamwork.say.heldLeft', { name: name(a), door, foe: name(b), secs: secs(n('secs')) }),
    apart: () => t('teamwork.say.apart', { name: name(a), secs: secs(n('secs')), near: num(n('near'), 0) }),
    cuffed: () => t(n('sure') ? 'teamwork.say.cuffed' : 'teamwork.say.cuffedNear', { name: name(a), other: name(b), secs: secs(n('secs')) }),
    notCuffed: () => t('teamwork.say.notCuffed', { other: name(b) }),
    unguarded: () => t('teamwork.say.unguarded', { other: name(b), secs: secs(n('gone')) }),
    roeLowered: () => t('teamwork.say.roeLowered', { name: name(a), other: name(b), what: String(x.what), how: n('away') ? 'away' : 'down' }),
  };
  return say[f.kind]?.() ?? null;
}
