#!/usr/bin/env node
/**
 * Translates a namespace of the UI's English messages (src/i18n/locales/en/<ns>.json) into every other language of
 * src/i18n/languages.ts with the local LLM (an OpenAI-compatible server: env `local_llm_url`, `local_llm_model`,
 * `local_llm_auth_token`; the token is never printed). Writes src/i18n/locales/<code>/<ns>.json, keeping messages a
 * language already has (only the missing ones are asked for), and checks each answer: the same keys, every `{name}`
 * placeholder kept. A language whose answer does not check out is left as it was and said.
 *
 *   node tools/translate-ui.mjs <namespace> [--only de,fr] [--redo]
 *
 * Only UI text goes out: never data, names of levels or anything confidential.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
const ns = args.find((a) => !a.startsWith('--'));
if (!ns || !/^[A-Za-z-]+$/.test(ns)) {
  console.error('usage: node tools/translate-ui.mjs <namespace> [--only de,fr] [--redo]');
  process.exit(2);
}
const only = (args[args.indexOf('--only') + 1] ?? '').split(',').filter((x) => args.includes('--only') && x);
const redo = args.includes('--redo');
const url = process.env.local_llm_url;
const model = process.env.local_llm_model;
const token = process.env.local_llm_auth_token;
if (!url || !model) {
  console.error('local_llm_url and local_llm_model must be set');
  process.exit(2);
}

const langs = [...readFileSync(`${root}src/i18n/languages.ts`, 'utf8').matchAll(/\{ code: '([^']+)', name: '([^']+)' \}/g)].map((m) => ({ code: m[1], name: m[2] })).filter((l) => l.code !== 'en');
const english = JSON.parse(readFileSync(`${root}src/i18n/locales/en/${ns}.json`, 'utf8'));
const placeholders = (s) => [...String(s).matchAll(/\{(\w+)/g)].map((m) => m[1]).sort().join(',');

async function ask(lang, todo) {
  const prompt =
    `Translate the values of this JSON object from English into ${lang.name} (language code ${lang.code}). ` +
    'It is the user interface of a desktop app; keep the text short, plain and friendly, as simple as for a 12-year-old. ' +
    'Keep every key exactly as it is, keep {placeholders} unchanged, keep "3DHeat" as it is. ' +
    'Answer with the JSON object only, no explanation.\n\n' +
    JSON.stringify(todo, null, 2);
  const r = await fetch(`${url.replace(/\/$/, '')}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ model, temperature: 0.2, messages: [{ role: 'user', content: prompt }], chat_template_kwargs: { enable_thinking: false } }),
  });
  if (!r.ok) throw new Error(`the LLM answered ${r.status}`);
  const text = (await r.json()).choices?.[0]?.message?.content ?? '';
  const json = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
  return JSON.parse(json);
}

let failed = 0;
for (const lang of langs) {
  if (only.length && !only.includes(lang.code)) continue;
  const file = `${root}src/i18n/locales/${lang.code}/${ns}.json`;
  const have = existsSync(file) && !redo ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const todo = Object.fromEntries(Object.entries(english).filter(([k]) => !(k in have)));
  if (!Object.keys(todo).length) continue;
  let got = null;
  for (let attempt = 0; attempt < 3 && !got; attempt++) {
    try {
      const a = await ask(lang, todo);
      const bad = Object.keys(todo).filter((k) => typeof a[k] !== 'string' || !a[k].trim() || placeholders(a[k]) !== placeholders(todo[k]));
      if (bad.length) throw new Error(`keys not right: ${bad.slice(0, 3).join(', ')}`);
      got = a;
    } catch (e) {
      console.warn(`${lang.code}: attempt ${attempt + 1}: ${e.message}`);
    }
  }
  if (!got) {
    failed++;
    console.error(`${lang.code}: not translated`);
    continue;
  }
  const out = {};
  for (const k of Object.keys(english)) if (k in have || k in got) out[k] = k in have ? have[k] : got[k];
  mkdirSync(`${root}src/i18n/locales/${lang.code}`, { recursive: true });
  writeFileSync(file, JSON.stringify(out, null, 2) + '\n');
  console.log(`${lang.code}: ${Object.keys(todo).length} message(s)`);
}
process.exit(failed ? 1 : 0);
