import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { looksEnglish, translatableWords, untranslatedKeys, type Catalog } from './untranslated';

/**
 * No message is left in English in another language (FB12-I3: the German UI
 * was half English). What is still English today is in
 * untranslated-baseline.json, which only shrinks: a new message needs its
 * translations, and one translated comes off the list. Both are done by
 * `node tools/i18n-translate.mjs` (the local model), or by hand.
 */

const LOCALES = join(__dirname, 'locales');
const read = (p: string) => JSON.parse(readFileSync(p, 'utf8'));

function catalog(code: string): Catalog {
  const out: Catalog = {};
  for (const f of readdirSync(join(LOCALES, code)).filter((x) => x.endsWith('.json'))) Object.assign(out, read(join(LOCALES, code, f)));
  return out;
}

const english = catalog('en');
const langs = readdirSync(LOCALES).filter((d) => d !== 'en');
const same: Record<string, string[]> = read(join(__dirname, 'same-as-english.json'));
const baseline: Record<string, string> = read(join(__dirname, 'untranslated-baseline.json')).keys;
const allowed = (key: string, lang: string) => baseline[key] === '*' || (baseline[key] ?? '').split(' ').includes(lang);
const left = new Map(langs.map((l) => [l, untranslatedKeys(english, catalog(l), new Set(same[l] ?? []))]));

describe('the translations', () => {
  it('tell English words from names, units and values', () => {
    expect(translatableWords('Row {i} of {n}')).toEqual(['Row']);
    expect(translatableWords('{n, plural, one {# row} other {# rows}}')).toEqual(['row', 'rows']);
    expect(translatableWords('{kind, select, crash {crashed} other {hit something}}')).toEqual(['crashed', 'hit', 'something']);
    expect(translatableWords('<kbd>Ctrl</kbd><kbd>K</kbd> · WebGPU · {v} px · K/D · OK')).toEqual([]);
    expect(translatableWords('War Thunder, DCS and Tacview')).toEqual(['and']);
    const en = { a: 'Delete', b: 'OK', c: 'Radar', d: 'Save view' };
    expect(untranslatedKeys(en, { a: 'Delete', b: 'OK', c: 'Radar', d: 'Ansicht speichern' }, new Set(['c']))).toEqual(['a']);
    expect(untranslatedKeys(en, {})).toEqual(['a', 'c', 'd']);
    // An older English text left when the English changed is English too.
    expect(looksEnglish('{kills} kills for {deaths} deaths in this spot about {size} across.')).toBe(true);
    expect(looksEnglish('{kills} Kills für {deaths} Tode an dieser Stelle')).toBe(false);
    expect(untranslatedKeys({ e: 'Shown here, with the rest' }, { e: 'Shown here and with the rest' })).toEqual(['e']);
  });

  it.each(langs)('leave no new message in English in %s', (lang) => {
    const fresh = left.get(lang)!.filter((k) => !allowed(k, lang));
    // Translate them: node tools/i18n-translate.mjs --lang <code> (or by hand).
    expect(fresh).toEqual([]);
  });

  it('leave nothing in English in German: it is written by hand with the change', () => {
    // The list below hides what a language still lacks. For German it may hide nothing: "Hide tips" stood in the
    // German interface through it (2026-12-21).
    expect(Object.keys(baseline).filter((k) => allowed(k, 'de'))).toEqual([]);
  });

  it('list only what is still English (the baseline only shrinks)', () => {
    const stale: string[] = [];
    for (const [key, where] of Object.entries(baseline)) {
      if (!(key in english)) {
        stale.push(`${key}: no such message`);
        continue;
      }
      const ls = where === '*' ? langs : where.split(' ');
      const done = ls.filter((l) => !left.get(l)!.includes(key));
      if (done.length) stale.push(`${key}: translated in ${done.join(' ')}`);
    }
    // Take them off: node tools/i18n-translate.mjs --baseline
    expect(stale).toEqual([]);
  });

  it('keep the same text as English only where English has it', () => {
    const wrong: string[] = [];
    for (const [lang, keys] of Object.entries(same)) {
      if (!langs.includes(lang)) wrong.push(`${lang}: no such language`);
      const cat = catalog(lang);
      for (const k of keys) if (!(k in english) || (k in cat && cat[k] !== english[k])) wrong.push(`${lang} ${k}`);
    }
    expect(wrong).toEqual([]);
  });
});
