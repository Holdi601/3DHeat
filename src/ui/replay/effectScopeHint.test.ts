/** Why no explosion shows, said under the choice: many matches at once and no unit picked. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SCOPE_ALL, SCOPE_NONE } from '../../match/together';
import { noneShownHint } from './EffectScope';

describe('the line under the explosions choice', () => {
  it('says why none show where one match is chosen by itself and no unit is picked', () => {
    // 43 War Thunder battles at once, 'auto': one match's only, none picked - none at all.
    expect(noneShownHint({ weapons: true, effects: 'auto', atOnce: 43, scope: SCOPE_NONE })).toBe(true);
    expect(noneShownHint({ weapons: true, effects: 'one', atOnce: 2, scope: SCOPE_NONE })).toBe(true);
  });

  it('says nothing where some show or none are asked for', () => {
    expect(noneShownHint({ weapons: true, effects: 'auto', atOnce: 43, scope: 7 })).toBe(false);
    expect(noneShownHint({ weapons: true, effects: 'all', atOnce: 43, scope: SCOPE_ALL })).toBe(false);
    expect(noneShownHint({ weapons: true, effects: 'auto', atOnce: 3, scope: SCOPE_ALL })).toBe(false);
    expect(noneShownHint({ weapons: false, effects: 'auto', atOnce: 43, scope: SCOPE_NONE })).toBe(false);
  });

  it('is under the choice, its "All" one click away', () => {
    const src = readFileSync(new URL('./EffectScope.tsx', import.meta.url), 'utf8');
    expect(src).toMatch(/<Segmented<Choice>[\s\S]*noneShownHint\(\{ weapons, effects, atOnce, scope \}\)[\s\S]*effect-scope-hint/);
  });
});
