#!/usr/bin/env node
// Translates the viewer's messages that are still English in the other 39
// languages through the local model (an OpenAI-compatible server), and keeps
// src/i18n/untranslated-baseline.json in step. Runs alone, without Claude:
//
//   node tools/i18n-translate.mjs                 every language, everything still English
//   node tools/i18n-translate.mjs --lang de,fr    some languages
//   node tools/i18n-translate.mjs --only a.b,c.d  only the messages whose keys start so
//   node tools/i18n-translate.mjs --dry           only count what is left
//   node tools/i18n-translate.mjs --baseline      only rewrite the baseline from the catalogs
//   --status <file>   writes progress as JSON there (for a status page)
//   --batch <n>       messages per request (default 25)
//   --parallel <n>    requests at once (default 1; more only if the server has the slots)
//   --examples        print the examples a language's requests start with, and stop
//   --max-wait <h>    hours to wait for a server that is away before stopping (default 24)
//
// The server: env local_llm_url (http://host:port), local_llm_model, and the
// bearer token in local_llm_auth_token (never printed). Which messages count as
// English: src/i18n/untranslated.ts. A translation is written only when it
// keeps the English message's values, choices and tags (the i18n tests check
// the same); one the model gives back unchanged ("Radar" in German) goes into
// src/i18n/same-as-english.json, so it is not asked again. Resumable: a second
// run asks only what is still left. Where src/i18n/glossary.<lang>.json exists,
// its terms, form of address and checks go into the prompt, and a translation
// with a banned variant is not written (glossary.test.ts checks the same).

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { looksEnglish, tagsOf, translatableWords, untranslatedKeys } from '../src/i18n/untranslated.ts';
import { argumentNames, messageParts } from '../src/i18n/message.ts';
import { lostChoice, sentenceForWord } from './i18n-choices.mjs';
import { withRetry } from './i18n-retry.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LOCALES = join(ROOT, 'src/i18n/locales');
const SAME = join(ROOT, 'src/i18n/same-as-english.json');
const BASELINE = join(ROOT, 'src/i18n/untranslated-baseline.json');

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const DRY = args.includes('--dry');
const BASELINE_ONLY = args.includes('--baseline');
const BATCH = Number(opt('--batch') ?? 25);
const STATUS = opt('--status');
const ONLY = opt('--only')?.split(',').filter(Boolean);
const PARALLEL = Math.max(1, Number(opt('--parallel') ?? 1));
const MAX_WAIT_MS = Number(opt('--max-wait') ?? 24) * 3600_000;

const ENGLISH_NAMES = {
  be: 'Belarusian', bg: 'Bulgarian', bs: 'Bosnian', ca: 'Catalan', cs: 'Czech', da: 'Danish', de: 'German', el: 'Greek', es: 'Spanish', et: 'Estonian',
  fi: 'Finnish', fr: 'French', ga: 'Irish', hr: 'Croatian', hu: 'Hungarian', is: 'Icelandic', it: 'Italian', ja: 'Japanese', ko: 'Korean', lb: 'Luxembourgish',
  lt: 'Lithuanian', lv: 'Latvian', mk: 'Macedonian', mt: 'Maltese', nl: 'Dutch', no: 'Norwegian (Bokmål)', pl: 'Polish', pt: 'Portuguese', ro: 'Romanian',
  ru: 'Russian', sk: 'Slovak', sl: 'Slovenian', sq: 'Albanian', sr: 'Serbian (Latin script)', sv: 'Swedish', tr: 'Turkish', uk: 'Ukrainian',
  zh: 'Simplified Chinese', 'zh-Hant': 'Traditional Chinese',
};

/** The program's own words, which the examples show in the language's form. */
const TERMS = ['heat', 'heatmap', 'row', 'rows', 'match', 'round', 'replay', 'level', 'spot', 'team', 'side', 'filter', 'figure', 'unit', 'volume', 'session', 'view', 'layer', 'waypoint', 'board', 'data', 'load', 'chart', 'note', 'camera', 'speed', 'player', 'kill', 'death', 'hit'];

const readJson = (p, fallback) => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : fallback);

/** A language's glossary (terms, address, checks), or null. */
const glossaryOf = (lang) => readJson(join(ROOT, `src/i18n/glossary.${lang}.json`), null);

/** The checks of a glossary a translation fails, by their reasons. */
function glossaryFails(glossary, source, text) {
  const out = [];
  for (const c of glossary?.checks ?? []) {
    if (c.en && !new RegExp(c.en, 'u').test(source)) continue;
    if (c.notEn && new RegExp(c.notEn, 'u').test(source)) continue;
    if (new RegExp(c.banned, 'u').test(text)) out.push(c.why);
  }
  return out;
}

/** Writes a catalog file the way the repo has them: two spaces, a final newline, the line ends it had. */
function writeCatalog(path, obj) {
  const crlf = existsSync(path) && readFileSync(path, 'utf8').includes('\r\n');
  let text = JSON.stringify(obj, null, 2) + '\n';
  if (crlf) text = text.replace(/\n/g, '\r\n');
  writeFileSync(path, text);
}

const enFiles = readdirSync(join(LOCALES, 'en')).filter((f) => f.endsWith('.json'));
const english = {};
const fileOf = {};
for (const f of enFiles) {
  const o = readJson(join(LOCALES, 'en', f), {});
  for (const k of Object.keys(o)) fileOf[k] = f;
  Object.assign(english, o);
}
const langs = readdirSync(LOCALES).filter((d) => d !== 'en' && existsSync(join(LOCALES, d)));
const wanted = opt('--lang') ? opt('--lang').split(',') : langs;

function catalogOf(lang) {
  const out = {};
  for (const f of enFiles) Object.assign(out, readJson(join(LOCALES, lang, f), {}));
  return out;
}

/** Rewrites the baseline: what is still English per key, "*" for every language. */
function writeBaseline() {
  const same = readJson(SAME, {});
  const byKey = new Map();
  for (const lang of langs) {
    for (const k of untranslatedKeys(english, catalogOf(lang), new Set(same[lang] ?? []))) {
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k).push(lang);
    }
  }
  const keys = {};
  for (const k of Object.keys(english)) {
    const l = byKey.get(k);
    if (l) keys[k] = l.length === langs.length ? '*' : l.join(' ');
  }
  writeCatalog(BASELINE, {
    about: 'Messages still English in some languages (FB12-I3). Only ever shrinks: untranslated.test.ts fails on English left anywhere else. Fill with: node tools/i18n-translate.mjs',
    keys,
  });
  return byKey.size;
}

if (BASELINE_ONLY) {
  console.log(`baseline: ${writeBaseline()} messages still English somewhere`);
  process.exit(0);
}

const status = { started: new Date().toISOString(), state: 'running', languages: {}, error: null };
const saveStatus = () => STATUS && writeFileSync(STATUS, JSON.stringify(status, null, 2));

/** Whether a translation keeps what the English message needs; the reason when not. */
function checkTranslation(source, text, glossary) {
  if (typeof text !== 'string' || !text.trim()) return 'empty';
  try {
    messageParts(text);
  } catch (e) {
    return `broken: ${e.message}`;
  }
  const want = [...argumentNames(source)].sort().join(',');
  const got = [...argumentNames(text)].sort().join(',');
  if (want !== got) return `values ${got} instead of ${want}`;
  if (tagsOf(source).join() !== tagsOf(text).join()) return 'tags changed';
  const lost = lostChoice(source, text);
  if (lost) return lost;
  if (sentenceForWord(source, text)) return 'a sentence for a word';
  const fails = glossaryFails(glossary, source, text);
  if (fails.length) return `glossary: ${fails.join('; ')}`;
  return null;
}

/**
 * POSTs JSON and reads the JSON answer. Plain node:http rather than fetch: a busy
 * server answers a long request after minutes, past fetch's five-minute wait for
 * the first byte.
 */
function postJson(url, body, token) {
  const u = new URL(url);
  const data = Buffer.from(JSON.stringify(body));
  const lib = u.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = lib.request(
      u,
      { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': data.length, ...(token ? { Authorization: `Bearer ${token}` } : {}) }, timeout: 20 * 60_000 },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          if (res.statusCode !== 200) return reject(Object.assign(new Error(`server said ${res.statusCode}`), { statusCode: res.statusCode }));
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          } catch (e) {
            reject(e);
          }
        });
        res.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new Error('no answer in 20 minutes')));
    req.on('error', reject);
    req.end(data);
  });
}

async function ask(lang, batch, examples) {
  const url = (process.env.local_llm_url ?? '').replace(/\/$/, '');
  const token = process.env.local_llm_auth_token;
  const model = process.env.local_llm_model;
  if (!url || !model) throw new Error('set local_llm_url and local_llm_model (and local_llm_auth_token)');
  const name = ENGLISH_NAMES[lang] ?? lang;
  const glossary = glossaryOf(lang);
  const system = [
    `You translate the user interface of 3DHeat, a program that shows heat maps and replays of video games, from English into ${name}.`,
    'Write plain, short, everyday words a 12-year-old understands. The examples below are already in the program: use their words for its terms (how they say heat, row, match, level, replay) and their way of addressing the user.',
    'Keep exactly as they are: every placeholder in braces ({name}, {n}); the ICU syntax of choices ({n, plural, one {...} other {...}}, {kind, select, a {...} other {...}}) - translate only the text inside the branches, keep the argument names and the keywords plural/select; for plurals use the plural categories of the language (one, few, many, other as it needs).',
    'Keep HTML tags such as <b>, <kbd>, <br> and what is inside <kbd> (Ctrl, Shift, W, F1); keep names of games, products and file formats (War Thunder, DCS, Counter-Strike 2, Tacview, WebGPU, CSV), units (m, km, s, px) and the "#" in plurals.',
    'Answer with one JSON object: the same keys, each with its translation. No comments, no code fences.',
    glossary?.address ?? '',
    glossary ? `Glossary - always use these words for the program's terms (English => ${name}):\n${Object.entries(glossary.terms).map(([en, tr]) => `- ${en} => ${tr}`).join('\n')}` : '',
    glossary?.checks?.length ? `Never break these rules:\n${glossary.checks.map((c) => `- ${c.why}`).join('\n')}` : '',
    examples.length ? `Examples (English => ${name}):\n${examples.map(([en, tr]) => `${en} => ${tr}`).join('\n')}` : '',
  ].join('\n');
  const body = {
    model,
    temperature: 0.1,
    // A thinking model would spend ten times the tokens thinking; translations need none.
    chat_template_kwargs: { enable_thinking: false },
    // An answer a few times the English's length at most: a model that starts repeating itself stops there
    // instead of holding the server's only slot for half an hour.
    max_tokens: 400 + batch.reduce((n, k) => n + english[k].length, 0),
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: JSON.stringify(Object.fromEntries(batch.map((k) => [k, english[k]])), null, 1) },
    ],
  };
  const json = await postJson(`${url}/v1/chat/completions`, body, token);
  let text = json.choices?.[0]?.message?.content ?? '';
  // Thinking models: drop the reasoning, and any fence round the answer.
  text = text.replace(/<think>[\s\S]*?<\/think>/g, '').replace(/^```(?:json)?\s*|\s*```\s*$/g, '').trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('no JSON in the answer');
  return JSON.parse(text.slice(start, end + 1));
}

async function translateLanguage(lang) {
  const same = readJson(SAME, {});
  const keepSame = new Set(same[lang] ?? []);
  const cat = catalogOf(lang);
  const glossary = glossaryOf(lang);
  const todo = untranslatedKeys(english, cat, keepSame).filter((k) => !ONLY || ONLY.some((p) => k.startsWith(p)));
  const st = (status.languages[lang] = { left: todo.length, done: 0, same: 0, rejected: 0 });
  saveStatus();
  if (DRY || !todo.length) return;
  // Messages already translated, the same for every request of the language (a prompt start the server can
  // keep in its cache): for each of the program's own terms, the shortest two that use it, so the model says
  // "heat", "row" or "match" as the rest of the program does, then a few for the tone.
  const mine = catalogOf(lang);
  const done = Object.keys(english).filter((k) => mine[k] && mine[k] !== english[k] && !looksEnglish(mine[k]) && english[k].length > 8 && english[k].length < 90);
  const examples = [];
  const seen = new Set();
  const take = (k) => {
    if (seen.has(english[k])) return;
    seen.add(english[k]);
    examples.push([english[k], mine[k]]);
  };
  for (const term of TERMS) {
    const re = new RegExp(`\\b${term}\\b`, 'i');
    done.filter((k) => re.test(english[k])).sort((x, y) => english[x].length - english[y].length).slice(0, 2).forEach(take);
  }
  for (const k of done.filter((x) => x.startsWith('shell.') || x.startsWith('common.')).slice(0, 8)) take(k);
  const examplesFor = () => examples;
  if (args.includes('--examples')) {
    console.log(examples.map(([en, tr]) => `${en} => ${tr}`).join('\n'));
    if (glossary) console.log(`\nglossary: ${Object.keys(glossary.terms).length} terms, ${glossary.checks?.length ?? 0} checks`);
    return;
  }
  const files = new Map();
  const fileObj = (f) => {
    if (!files.has(f)) files.set(f, readJson(join(LOCALES, lang, f), {}));
    return files.get(f);
  };
  const flush = () => {
    for (const [f, obj] of files) {
      // In the English order, so a diff shows what changed.
      const en = readJson(join(LOCALES, 'en', f), {});
      const ordered = {};
      for (const k of Object.keys(en)) if (k in obj) ordered[k] = obj[k];
      writeCatalog(join(LOCALES, lang, f), ordered);
    }
    const all = readJson(SAME, {});
    const kept = [...keepSame].filter((k) => k in english).sort();
    if (kept.length) all[lang] = kept;
    else delete all[lang];
    writeCatalog(SAME, all);
  };
  // The server may be away a while (a PC asleep, a network gone, its one slot busy): wait and ask again,
  // longer each time, for up to --max-wait hours (status "waiting for Qwen"). An answer that is no use is
  // asked three times, then its batch stays English for a later run; five such batches in a row stop the run.
  let skippedInARow = 0;
  const askHard = async (batch) => {
    const r = await withRetry(() => ask(lang, batch, examplesFor(batch)), {
      maxWaitMs: MAX_WAIT_MS,
      onWait: (e, ms, since) => {
        status.state = 'waiting for Qwen';
        status.error = `${lang}: ${e.message}`;
        status.lastError = { at: new Date().toISOString(), message: status.error };
        status.waitingSince = new Date(since).toISOString();
        status.retryAt = new Date(Date.now() + ms).toISOString();
        saveStatus();
        console.log(`waiting for Qwen ${Math.round(ms / 1000)} s (${status.error})`);
      },
      onRecover: () => {
        status.state = 'running';
        status.error = null;
        delete status.waitingSince;
        delete status.retryAt;
        saveStatus();
        console.log('Qwen answers again');
      },
      onAnswerError: (e, n) => {
        status.lastError = { at: new Date().toISOString(), message: `${lang}: ${e.message}` };
        saveStatus();
        console.log(`unusable answer (${n}): ${e.message}`);
      },
    });
    if (r.ok) {
      skippedInARow = 0;
      return r.value;
    }
    if (++skippedInARow >= 5) throw new Error(`five batches in a row without a usable answer: ${r.error.message}`);
    console.log(`left ${batch.length} messages for a later run: ${r.error.message}`);
    return {};
  };
  for (let i = 0; i < todo.length; i += BATCH * PARALLEL) {
    const batches = [];
    for (let j = i; j < Math.min(todo.length, i + BATCH * PARALLEL); j += BATCH) batches.push(todo.slice(j, j + BATCH));
    const answers = await Promise.all(batches.map(askHard));
    const answer = Object.assign({}, ...answers);
    const batch = batches.flat();
    for (const k of batch) {
      const tr = answer[k];
      const bad = checkTranslation(english[k], tr, glossary);
      if (bad) {
        st.rejected++;
        continue;
      }
      if (tr === english[k]) {
        // A word or two may stay ("Radar", "Status"); a whole sentence given back is a translation that did not happen.
        if (translatableWords(english[k]).length > 2) {
          st.rejected++;
          continue;
        }
        keepSame.add(k);
        st.same++;
      } else {
        fileObj(fileOf[k])[k] = tr;
        st.done++;
      }
    }
    st.left = todo.length - Math.min(todo.length, i + batch.length);
    flush();
    saveStatus();
    console.log(`${lang}: ${Math.min(todo.length, i + batch.length)}/${todo.length} (${st.done} translated, ${st.same} kept, ${st.rejected} rejected)`);
  }
}

try {
  for (const lang of wanted) await translateLanguage(lang);
  status.state = 'done';
  if (DRY) for (const [l, s] of Object.entries(status.languages)) console.log(`${l}: ${s.left} still English`);
} catch (e) {
  status.state = 'failed';
  status.error = e.message;
  delete status.retryAt;
  console.error(`stopped: ${e.message}`);
  process.exitCode = 1;
} finally {
  if (!DRY) console.log(`baseline: ${writeBaseline()} messages still English somewhere`);
  status.finished = new Date().toISOString();
  saveStatus();
}
