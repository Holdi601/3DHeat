import { describe, expect, it } from 'vitest';
import { lostChoice } from './i18n-choices.mjs';

describe('lostChoice', () => {
  const en = 'keeps {ord, select, one {every {step}st} two {every {step}nd} other {every {step}th}} row';
  it('names the word a translation dropped', () => {
    expect(lostChoice(en, 'behält {ord, select, one {jede {step}.} other {jede {step}.}} Zeile')).toBe('ord lost "two"');
    expect(lostChoice(en, 'behält jede {step}. Zeile {ord}')).toBe('lost the choice ord');
  });
  it('lets a full translation and a language with its own plurals through', () => {
    expect(lostChoice(en, 'behält {ord, select, one {jede {step}.} two {jede {step}.} other {jede {step}.}} Zeile')).toBeNull();
    expect(lostChoice('{n, plural, one {# row} other {# rows}}', '{n, plural, one {#} few {#} many {#} other {#}}')).toBeNull();
  });
});
