import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * One word per term in a language (FB12-I3: German said heat as Heat,
 * Heatmap, Intensität and Hitze; French mixed tu and vous). Each
 * glossary.<lang>.json lists the program's terms for the model
 * (tools/i18n-translate.mjs) and checks: a check fails on every message whose
 * translation has a banned variant, where the English matches `en` (any
 * message when there is none) and not `notEn`.
 */

interface Check {
  why: string;
  en?: string;
  notEn?: string;
  banned: string;
}
interface Glossary {
  about: string;
  address?: string;
  terms: Record<string, string>;
  checks: Check[];
}

const LOCALES = join(__dirname, 'locales');
const read = (p: string) => JSON.parse(readFileSync(p, 'utf8'));

function catalog(code: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of readdirSync(join(LOCALES, code)).filter((x) => x.endsWith('.json'))) Object.assign(out, read(join(LOCALES, code, f)));
  return out;
}

const english = catalog('en');
const glossaries = readdirSync(__dirname)
  .map((f) => /^glossary\.([\w-]+)\.json$/.exec(f)?.[1])
  .filter((l): l is string => !!l);

/** The messages of `lang` a check flags, as "key: text". */
function violations(check: Check, en: Record<string, string>, tr: Record<string, string>): string[] {
  const banned = new RegExp(check.banned, 'u');
  const want = check.en ? new RegExp(check.en, 'u') : null;
  const skip = check.notEn ? new RegExp(check.notEn, 'u') : null;
  const out: string[] = [];
  for (const [k, text] of Object.entries(tr)) {
    const source = en[k];
    if (typeof text !== 'string' || source === undefined || text === source) continue;
    if (want && !want.test(source)) continue;
    if (skip?.test(source)) continue;
    if (banned.test(text)) out.push(`${k}: ${text}`);
  }
  return out;
}

describe('the glossaries', () => {
  it('exist for German and French', () => {
    expect(glossaries).toEqual(expect.arrayContaining(['de', 'fr']));
  });

  it('flag a banned variant only where the English has the term', () => {
    const check = { why: 'heat', en: '\\b[Hh]eat\\b', notEn: '[Ii]ntensit', banned: 'Hitze|[Ii]ntensität' };
    const en = { a: 'Heat here', b: 'Centre intensity', c: 'Minimum heat', d: 'Speed' };
    const de = { a: 'Heat hier', b: 'Intensität in der Mitte', c: 'Mindestintensität', d: 'Hitze' };
    expect(violations(check, en, de)).toEqual(['c: Mindestintensität']);
    const du = { why: 'du', banned: '(?<![\\p{L}])Ihnen(?![\\p{L}])' };
    expect(violations(du, { x: 'for you' }, { x: 'für Ihnen' })).toEqual(['x: für Ihnen']);
  });

  it.each(glossaries)('hold in %s', (lang) => {
    const g: Glossary = read(join(__dirname, `glossary.${lang}.json`));
    expect(existsSync(join(LOCALES, lang))).toBe(true);
    expect(Object.keys(g.terms).length).toBeGreaterThan(0);
    const tr = catalog(lang);
    const found: Record<string, string[]> = {};
    for (const check of g.checks) {
      const v = violations(check, english, tr);
      if (v.length) found[check.why] = v;
    }
    // Fix the messages (by hand or with node tools/i18n-translate.mjs), or the glossary if the term changed.
    expect(found).toEqual({});
  });
});
