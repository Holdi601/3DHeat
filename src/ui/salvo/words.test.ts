/** What the Aim and shells window writes of single shots: a CS2 match counts in inches, and misses by a hand's width. */
import { beforeAll, describe, expect, it } from 'vitest';
import { setLanguage } from '../../i18n';
import { shotBandKm, summarise, verdictOf } from '../../salvo/verdict';
import type { Volley } from '../../salvo/volleys';
import { fixWords, formatOff } from './SalvoLabels';
import { bandWords, sayWords } from './SalvoPanel';
import { PRESET_UNITS } from '../../units/units';

const INCH = 0.0254;
/** A bullet at a person `metres` away, `side` inches beside the middle. */
const shot = (metres: number, side: number, extra: Partial<Volley> = {}): Volley =>
  ({
    row: 1, time: 5, shells: 1, distance: metres / INCH, unitMetres: INCH, ellipseSide: 0, aimRange: NaN, aimSide: side, aimUp: 0, upLift: 0, upOff: 20,
    target: 'E', targetHow: 'nearest', targetLength: 32, hits: 0, hitsExpected: 0, hitsBest: 0.9, luckP: NaN, luckJudged: false, spreadP: NaN, shellH: [], shellV: [],
    leadSide: side, leadRange: NaN, turned: false, turnDegrees: 0, speedChange: 0, seconds: 0, targetSideSpeed: 0, missReason: 'aim', ...extra,
  }) as unknown as Volley;

describe('single shots in words and numbers', () => {
  beforeAll(() => setLanguage('en'));

  it('puts a shot in the range it was fired at', () => {
    const vs = [shot(12, 20), shot(18, 20), shot(44, 20)];
    const s = summarise(vs, shotBandKm(vs));
    expect(s.bands.map(bandWords)).toEqual(['10–20 m', '40–50 m']);
    // A tank's metres: half-kilometre bands as before.
    const tanks = [shot(0, 5, { distance: 300, unitMetres: 1 }), shot(0, 5, { distance: 1200, unitMetres: 1 })];
    expect(summarise(tanks, shotBandKm(tanks)).bands.map(bandWords)).toEqual(['0–0.5 km', '1–1.5 km']);
  });

  it('says how far off, not "0 m"', () => {
    const v = shot(12, 14);
    expect(sayWords(v, verdictOf(v))).toBe('Your aim was off by 0.36 m (too far right).');
    expect(fixWords({ to: [0, 0, 0], side: -0.36, range: 0, up: 0, lead: false }, (m) => formatOff(m, PRESET_UNITS.metric))).toBe('Aim 0.36 m further left');
  });

  it('speaks of no ship where none is', () => {
    const none = shot(12, 0, { target: '' });
    expect(sayWords(none, verdictOf(none))).not.toMatch(/ship/i);
    // A tank crossing: the lead was too small.
    const led = shot(0, -9, { distance: 900, unitMetres: 1, targetLength: 6.5, targetSideSpeed: 10, seconds: 1 });
    expect(verdictOf(led).say).toBe('ledLittle');
    expect(sayWords(led, verdictOf(led))).toBe('Your aim was off by 9.0 m (too far left).');
  });
});
