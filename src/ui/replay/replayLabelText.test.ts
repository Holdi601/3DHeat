/**
 * The unit labels the native viewport draws from their words (`NativeLabels.text`): their classes as the page's
 * own label toggles them, and the characters drawn into the atlas ahead of the first frame that shows them.
 */
import { describe, expect, it } from 'vitest';
import { labelChars, labelClass } from './ReplayOverlay';

describe('unit labels drawn from their words', () => {
  it('carry the classes the page label would', () => {
    const r = { follow: 3, selected: 'u1', pairFrom: null, pair: [4, 5] };
    expect(labelClass(r, { key: 'u1', kind: 'player' }, 3, false)).toBe('replay-label followed selected');
    expect(labelClass(r, { key: 'u2', kind: 'ai' }, 4, true)).toBe('replay-label picked ai alarm');
    expect(labelClass({ follow: null, selected: null, pairFrom: 7, pair: null }, { key: 'x', kind: 'player' }, 7, false)).toBe('replay-label picked');
  });

  it('warm every letter of the names, the digits and the separators, once each', () => {
    const s = labelChars([{ name: 'Ödön 2' }, { name: 'Zoë' }, { name: 'Ödön 2' }]);
    for (const ch of '0123456789·−.:ÖöëZ') expect(s).toContain(ch);
    expect(new Set(s).size).toBe(s.length);
  });
});
