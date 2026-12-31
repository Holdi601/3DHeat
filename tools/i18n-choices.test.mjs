import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { lostChoice, sentenceForWord } from './i18n-choices.mjs';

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

describe('sentenceForWord', () => {
  it('tells an explanation from a long word', () => {
    expect(sentenceForWord('Guard', 'Protege a una unidad o lugar, y lucha por él: un sector.')).toBe(true);
    expect(sentenceForWord('AoS', 'Ángulo de deslizamiento')).toBe(false);
    expect(sentenceForWord('Bar', 'Горизонтальная диаграмма')).toBe(false);
  });
  it('finds none in the catalogs', () => {
    const root = 'src/i18n/locales';
    const read = (lang, file) => JSON.parse(readFileSync(`${root}/${lang}/${file}`, 'utf8'));
    const found = [];
    for (const file of readdirSync(`${root}/en`).filter((f) => f.endsWith('.json'))) {
      const en = read('en', file);
      for (const lang of readdirSync(root)) {
        if (lang === 'en' || !readdirSync(`${root}/${lang}`).includes(file)) continue;
        for (const [key, text] of Object.entries(read(lang, file)))
          if (typeof en[key] === 'string' && typeof text === 'string' && sentenceForWord(en[key], text)) found.push(`${lang} ${key}`);
      }
    }
    expect(found).toEqual([]);
  });
});
