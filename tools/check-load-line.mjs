#!/usr/bin/env node
/**
 * The load line at the edge of the 3D view (src/load, src/ui/load/LoadLine.tsx) on a real page. Without data of one's
 * own: test rows, then made-up parts in the register in each look (loading, only finer detail, loaded but incomplete,
 * everything loaded), each checked for its words, for staying clear of the time bar and the key hints, and pictured.
 * With a recording of one's own (`--data`, its level found in the served levels folder as a person's would be): the
 * line pictured at the start, the middle and the end of the real load, with what it said each second.
 *
 *   npx vite --port 5342 --strictPort --host 127.0.0.1
 *   node tools/check-load-line.mjs http://127.0.0.1:5342/ [--gpu] [--lang de] [--layout classic] [--data <file> [--level <glb>]]
 *
 * Pictures go to the folder in HEAT3D_SHOTS.
 */
import { mkdirSync } from 'node:fs';
import { chromium } from './browser-guard.mjs';

const url = process.argv[2];
if (!url || url.startsWith('--')) {
  console.log('usage: node tools/check-load-line.mjs <dev server address> [--gpu] [--lang de] [--layout classic] [--data <file> [--level <glb>]]');
  process.exit(2);
}
const has = (f) => process.argv.includes(f);
const arg = (f, or) => (has(f) ? process.argv[process.argv.indexOf(f) + 1] : or);
const lang = arg('--lang', 'en');
const layout = arg('--layout', 'docks');
const own = arg('--data', null);
const dir = process.env.HEAT3D_SHOTS;
if (dir) mkdirSync(dir, { recursive: true });
let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({
  headless: true,
  args: ['--renderer-process-limit=2', '--num-raster-threads=2', ...(has('--gpu') ? ['--use-angle=d3d11', '--ignore-gpu-blocklist'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'])],
});
try {
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 }, locale: lang });
  await ctx.addInitScript((l) => localStorage.setItem('heat3d.language', l), lang);
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  // A page busy loading may take long to give a picture: waited for, and a missed one is said, not fatal.
  const shot = async (name) =>
    dir &&
    p
      .screenshot({ path: `${dir}/load-line-${own ? 'own' : 'made'}-${layout}-${lang}-${name}.png`, timeout: 120_000 })
      .catch((e) => console.log(`     no picture ${name}: ${e.message.split('\n')[0]}`));
  /** The line now: its look, words, and whether it is clear of the time bar and the key hints. */
  const line = () =>
    p.evaluate(() => {
      const el = document.querySelector('[data-testid="load-line"]');
      if (!el) return { mode: 'hidden', text: '', clear: true };
      const r = el.getBoundingClientRect();
      const meets = (sel) =>
        [...document.querySelectorAll(sel)].some((o) => {
          const b = o.getBoundingClientRect();
          return b.width > 0 && r.left < b.right && r.right > b.left && r.top < b.bottom && r.bottom > b.top;
        });
      return { mode: el.dataset.mode, text: el.textContent.trim(), clear: !meets('.timeline-bar, [data-testid="view-hint"]') };
    });
  await p.goto(`${url}?layout=${layout}`, { waitUntil: 'load', timeout: 180_000 });
  await p.waitForFunction(() => !!window.__3dheat_engine && !!window.__3dheat, null, { timeout: 180_000 });
  await p.click('[data-testid="crash-first"] button, .crash-notice button', { timeout: 2000 }).catch(() => undefined);

  if (own) {
    const [chooser] = await Promise.all([
      p.waitForEvent('filechooser', { timeout: 20_000 }),
      p.evaluate(() => {
        delete window.showOpenFilePicker;
        delete window.showDirectoryPicker;
        return window.__3dheat.modules['ui/shell/openCommands']().then((m) => void m.runOpen(null, 'files'));
      }),
    ]);
    await chooser.setFiles(own);
    await p.waitForSelector('[data-testid="load-card-go"]:not([disabled])', { timeout: 120_000 }).then((el) => el.click());
    // `--level`: the recording's map as a file of the page's own, through the level loader as a person's pick goes.
    const level = arg('--level', null);
    if (level) {
      await p.waitForFunction(() => !!window.__3dheat.useStore.getState().dataset, null, { timeout: 180_000 });
      await p.evaluate(() => document.body.appendChild(Object.assign(document.createElement('input'), { type: 'file', id: 'll-level', hidden: true })));
      await p.setInputFiles('#ll-level', level);
      await p.evaluate(() => {
        const file = document.getElementById('ll-level').files[0];
        void window.__3dheat.modules['data/modelLoader']().then(async ({ modelLoader }) => {
          const m = await modelLoader.load(file, 4_000_000);
          window.__3dheat.useStore.getState().setLevel({ ...m, kind: 'model', name: file.name.replace(/\.glb$/i, ''), opacity: 1, desaturate: 0.85, brightness: 0.9, wireframe: false });
        });
      });
    }
    // Each second what the line says, pictures at the first words, halfway and at the end.
    const said = [];
    let first = false;
    let end = null;
    for (let s = 0; s < 240; s++) {
      await wait(1000);
      const l = await line();
      said.push(`${s}s ${l.mode}: ${l.text}`);
      console.log(said[said.length - 1]);
      if (!l.clear) check(`the line at ${s}s is clear of the time bar and the hints`, false, l.text);
      if (l.mode !== 'hidden' && !first) {
        first = true;
        await shot('1-start');
      }
      if (s === 20) await shot('2-middle');
      if (first && (l.mode === 'done' || l.mode === 'incomplete' || l.mode === 'hidden')) {
        end = l;
        await shot('3-end');
        break;
      }
    }
    check('the line showed while the recording and its parts came', first);
    check('the line ended in "Everything loaded", or says what is missing', !!end, end ? `${end.mode}: ${end.text}` : 'still loading after 4 minutes');
    await wait(3000);
    await shot('4-after');
  } else {
    await p.evaluate(() => window.__3dheat.generate(200_000));
    await p.waitForFunction(() => !!window.__3dheat.useStore.getState().dataset, null, { timeout: 120_000 });
    await wait(3000);
    const reg = await p.evaluateHandle(() => window.__3dheat.modules['load/register']());
    // Loading: a map in bytes, figures by count, a part without a total.
    await p.evaluate((r) => {
      r.resetLoads();
      r.report('t-level', { kind: 'level', name: 'test level', done: 62 * 2 ** 20, total: 140 * 2 ** 20, unit: 'bytes', look: 'no map under the data yet' });
      r.report('t-fig', { kind: 'figures', done: 12, total: 20, unit: 'count', look: 'people stand as simple figures' });
      r.report('t-tex', { kind: 'textures', done: 310, unit: 'count' });
    }, reg);
    let l = await line();
    for (let i = 0; i < 20 && l.mode !== 'loading'; i++) l = (await wait(250), await line());
    check('loading: says the parts, how much of how much', l.mode === 'loading' && /62(\.0)? MB/.test(l.text) && /12/.test(l.text), l.text);
    check('loading: clear of the time bar and the hints', l.clear);
    await p.click('[data-testid="load-line"] .load-line-head');
    await wait(400);
    check('loading: the list opens with a row a part', (await p.locator('[data-testid="load-list"] li').count()) >= 4);
    await shot('1-loading');
    // Only finer detail left: the quiet look.
    await p.evaluate((r) => {
      r.finish('t-level');
      r.finish('t-fig');
      r.report('t-tex', { kind: 'textures', fine: true, done: 40, total: 212, unit: 'count' });
    }, reg);
    await wait(900);
    l = await line();
    check('only finer detail: the quiet look, never a fault', l.mode === 'fine' && /40/.test(l.text), l.text);
    await shot('2-fine');
    // Loaded, but weapons without a model: stays, in its own look.
    await p.evaluate((r) => {
      r.finish('t-tex');
      r.missing('t-weapons', 'weapons', '8 weapons have no model on this PC');
    }, reg);
    await wait(900);
    l = await line();
    check('incomplete: stays and says what is missing', l.mode === 'incomplete' && /8 weapons/.test(l.text), l.text);
    await shot('3-incomplete');
    // Everything there: a short "Everything loaded", then gone.
    await p.evaluate((r) => {
      r.report('t-again', { kind: 'level' });
    }, reg);
    await wait(900);
    await p.evaluate((r) => {
      r.drop('t-weapons');
      r.finish('t-again');
    }, reg);
    await wait(600);
    l = await line();
    check('done: "Everything loaded" for a moment', l.mode === 'done', l.text);
    await shot('4-done');
    await wait(2600);
    l = await line();
    check('done: then gone', l.mode === 'hidden', l.text);
    // A quick part never shows (no flicker).
    await p.evaluate((r) => {
      r.report('t-quick', { kind: 'figures' });
      setTimeout(() => r.finish('t-quick'), 200);
    }, reg);
    await wait(700);
    check('a part of 0.2 s never shows', (await line()).mode === 'hidden');
  }
  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
} finally {
  await browser.close();
}
console.log(failed ? `${failed} FAILED` : 'All passed.');
process.exit(failed ? 1 : 0);
