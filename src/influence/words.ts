/** An influence in the user's words: "Spread 7 % tighter", "Crouched", "Slowed: attacks 40 slower". */

import { has, num, t } from '../i18n';
import type { InfluenceChange, InfluenceSpan } from './types';

const hasKey = has;

/** The span's own name: a shared state id in the user's language, else the game's name. */
export function influenceName(s: Pick<InfluenceSpan, 'id' | 'name'>): string {
  const key = `influence.state.${s.id}`;
  return hasKey(key) ? t(key) : s.name || s.id;
}

/** One change in words; '' when it says nothing (no `what` and no size). */
export function changeText(c: InfluenceChange): string {
  if (!c.what) return '';
  const plain = `influence.change.${c.what}`;
  if (hasKey(plain)) return t(plain);
  if (c.factor !== undefined && Number.isFinite(c.factor) && c.factor !== 1) {
    const key = `influence.change.${c.what}.${c.factor > 1 ? 'up' : 'down'}`;
    const pct = `${num(Math.round(Math.abs(c.factor - 1) * 1000) / 10, 0)} %`;
    if (hasKey(key)) return t(key, { pct });
    return `${c.what} ×${num(c.factor, 2)}`;
  }
  const what = hasKey(`influence.what.${c.what}`) ? t(`influence.what.${c.what}`) : c.what;
  if (c.add !== undefined && Number.isFinite(c.add) && c.add !== 0) {
    return t('influence.addLine', { what, sign: c.add > 0 ? '+' : '−', value: num(Math.abs(c.add), Number.isInteger(c.add) ? 0 : 2), unit: c.unit ? ` ${c.unit}` : '' });
  }
  return what;
}

/** All changes of a span, joined; with the note that the size is unknown where none is given. */
export function spanChanges(s: Pick<InfluenceSpan, 'changes' | 'sizeSource'>): string {
  const parts = s.changes.map(changeText).filter(Boolean);
  if (parts.length) return parts.join(' · ');
  return s.sizeSource === 'developer' ? t('influence.direction') : t('influence.noSize');
}

/** The direction word. */
export const effectWord = (e: number): string => t(e > 0 ? 'influence.helps' : e < 0 ? 'influence.hinders' : 'influence.unclear');
