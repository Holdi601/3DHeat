#!/usr/bin/env node
// Takes the languages the central translation job (tools/i18n-translate.mjs, run in
// its own worktree) has finished into this checkout, without losing anything main
// has since: a message main already has translated stays as it is (hand fixes
// win); the job's translation is taken only where main is still English and the
// English text is the same in both checkouts (a changed English message is asked
// again later). Messages the job kept in English join src/i18n/same-as-english.json.
//
//   node tools/i18n-merge-job.mjs --from H:/worktrees/i18n-job --lang es,it
//   node tools/i18n-translate.mjs --baseline       then: npx vitest run src/i18n
//
// Only the languages named are read from the job; never name one that was
// corrected by hand on main since the job started unless main's version should lose.

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tagsOf, untranslatedKeys } from '../src/i18n/untranslated.ts';
import { argumentNames, messageParts } from '../src/i18n/message.ts';
import { lostChoice, sentenceForWord } from './i18n-choices.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const JOB = opt('--from') && resolve(opt('--from'));
const LANGS = (opt('--lang') ?? '').split(',').filter(Boolean);
if (!JOB || !LANGS.length || !existsSync(join(JOB, 'src/i18n/locales'))) {
  console.error('usage: node tools/i18n-merge-job.mjs --from <job worktree> --lang es,it');
  process.exit(2);
}
if (resolve(JOB) === resolve(ROOT)) {
  console.error('--from is this checkout');
  process.exit(2);
}

const readJson = (p, fallback) => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : fallback);
const locales = (root) => join(root, 'src/i18n/locales');

/** Writes a catalog the way the repo has them: two spaces, a final newline, the line ends it had. */
function writeCatalog(path, obj) {
  const crlf = existsSync(path) && readFileSync(path, 'utf8').includes('\r\n');
  let text = JSON.stringify(obj, null, 2) + '\n';
  if (crlf) text = text.replace(/\n/g, '\r\n');
  writeFileSync(path, text);
}

/** Whether a translation keeps the English message's values, choices and tags. */
function keepsShape(source, text) {
  if (typeof text !== 'string' || !text.trim()) return false;
  try {
    messageParts(text);
  } catch {
    return false;
  }
  if ([...argumentNames(source)].sort().join() !== [...argumentNames(text)].sort().join()) return false;
  if (lostChoice(source, text) || sentenceForWord(source, text)) return false;
  return tagsOf(source).join() === tagsOf(text).join();
}

const enFiles = readdirSync(join(locales(ROOT), 'en')).filter((f) => f.endsWith('.json'));
const english = {};
const jobEnglish = {};
for (const f of enFiles) {
  Object.assign(english, readJson(join(locales(ROOT), 'en', f), {}));
  Object.assign(jobEnglish, readJson(join(locales(JOB), 'en', f), {}));
}
const SAME = join(ROOT, 'src/i18n/same-as-english.json');
const jobSame = readJson(join(JOB, 'src/i18n/same-as-english.json'), {});

for (const lang of LANGS) {
  const same = readJson(SAME, {});
  const mainCat = {};
  for (const f of enFiles) Object.assign(mainCat, readJson(join(locales(ROOT), lang, f), {}));
  const open = new Set(untranslatedKeys(english, mainCat, new Set(same[lang] ?? [])));
  const keptByJob = new Set(jobSame[lang] ?? []);
  const keep = new Set(same[lang] ?? []);
  let taken = 0;
  let kept = 0;
  let changedEnglish = 0;
  let broken = 0;
  for (const f of enFiles) {
    const en = readJson(join(locales(ROOT), 'en', f), {});
    const path = join(locales(ROOT), lang, f);
    const mine = readJson(path, {});
    const job = readJson(join(locales(JOB), lang, f), {});
    const out = {};
    let changed = false;
    for (const k of Object.keys(en)) {
      let v = mine[k];
      if (open.has(k)) {
        if (jobEnglish[k] !== en[k]) {
          if (typeof job[k] === 'string' && job[k] !== jobEnglish[k]) changedEnglish++;
        } else if (keptByJob.has(k)) {
          keep.add(k);
          kept++;
        } else if (typeof job[k] === 'string' && job[k] !== en[k]) {
          if (keepsShape(en[k], job[k])) {
            v = job[k];
            taken++;
            changed = true;
          } else broken++;
        }
      }
      if (v !== undefined) out[k] = v;
    }
    for (const k of Object.keys(mine)) if (!(k in out)) out[k] = mine[k];
    if (changed) writeCatalog(path, out);
  }
  const list = [...keep].filter((k) => k in english).sort();
  if (list.length) same[lang] = list;
  else delete same[lang];
  writeCatalog(SAME, same);
  console.log(`${lang}: ${open.size} English on main, ${taken} translations taken, ${kept} kept in English, ${changedEnglish} skipped (English changed since), ${broken} broken`);
}
console.log('next: node tools/i18n-translate.mjs --baseline, then npx vitest run src/i18n');
