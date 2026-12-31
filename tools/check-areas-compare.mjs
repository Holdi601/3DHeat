#!/usr/bin/env node
/**
 * Areas and groups on a real page, by real clicks: the rail's Area tool closes a polygon in two steps (corners on the
 * ground, then heights); its card makes it a group; the Compare window has two groups with areas and what they count,
 * says how many moments they rest on, folds p, q and size away; "Show on the map" brings the bar with the two groups,
 * and "Back to the heat" the picture before. Then the Charts bar: one button beside the time line opens it, pointing at a
 * bar shows only its moments and says so, a click keeps a filter and a second click lets go, a chart is pinned as a sign
 * in the world, folds to its plate and comes back; on Match it has who is still alive. Made-up data only.
 *
 *   node tools/demo-data.mjs                                  once: the demo tables in tools/.shots/demo
 *   npx vite --port 5291 --strictPort --host 127.0.0.1
 *   node tools/check-areas-compare.mjs http://127.0.0.1:5291/ [--gpu] [--sizes 1366,1600] [--lang de]
 *
 * Pictures go to the folder in HEAT3D_SHOTS. Exit code 1 when a check fails.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from './browser-guard.mjs';

const url = process.argv[2];
if (!url || url.startsWith('--')) {
  console.log('usage: node tools/check-areas-compare.mjs <dev server address> [--gpu] [--sizes 1366,1600] [--lang de]');
  process.exit(2);
}
const arg = (f, or) => (process.argv.includes(f) ? process.argv[process.argv.indexOf(f) + 1] : or);
const DEMO = resolve(import.meta.dirname, '.shots', 'demo');
const dir = process.env.HEAT3D_SHOTS;
if (dir) mkdirSync(dir, { recursive: true });
const lang = arg('--lang', 'en');
const id = (t) => `[data-testid="${t}"]`;
let failed = 0;
let at = '';
const check = (name, good, detail = '') => {
  if (!good) failed++;
  console.log(`${good ? 'ok  ' : 'FAIL'} ${at}: ${name}${detail !== '' ? ` - ${detail}` : ''}`);
};

const b = await chromium.launch({
  headless: true,
  args: ['--renderer-process-limit=2', '--num-raster-threads=2', '--host-resolver-rules=MAP *.workers.dev ~NOTFOUND', ...(process.argv.includes('--gpu') ? ['--use-angle=d3d11', '--ignore-gpu-blocklist'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'])],
});

/** A square of ground round a share of the data's middle, clicked corner by corner with the Area tool. */
async function drawArea(p, cx, cz, half, shot) {
  await p.click(id('rail-area'));
  await p.locator(id('area-steps')).waitFor({ timeout: 5000 });
  const spots = await p.evaluate(([x, z, h]) => {
    const d = window.__3dheat.useStore.getState().dataset.bounds;
    const e = window.__3dheat_engine;
    const r = e.canvas?.getBoundingClientRect?.() ?? document.querySelector('canvas').getBoundingClientRect();
    const at = (axis, s) => d[`min${axis}`] + (d[`max${axis}`] - d[`min${axis}`]) * s;
    return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, c]) => {
      const q = e.project(at('X', x + a * h), d.minY, at('Z', z + c * h));
      return q && [q.x + r.left, q.y + r.top];
    });
  }, [cx, cz, half]);
  for (const s of spots) {
    if (!s) throw new Error('a corner is behind the camera');
    await p.mouse.move(s[0], s[1]);
    await p.mouse.click(s[0], s[1]);
    await p.waitForTimeout(250);
  }
  if (shot) await shot('corners');
  await p.click(id('area-close'));
  await p.waitForTimeout(400);
}

for (const width of arg('--sizes', '1366,1600').split(',').map(Number)) {
  at = `${width} ${lang}`;
  const height = { 1366: 768, 2560: 1440 }[width] ?? 900;
  const ctx = await b.newContext({ viewport: { width, height } });
  await ctx.addInitScript((l) => localStorage.setItem('heat3d.language', l), lang);
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  const shot = (n) => (dir ? p.screenshot({ path: `${dir}/areas-${n}-${width}-${lang}.png` }) : undefined);
  /** One part of the walk: when it stumbles the rest still runs, with a picture of where it stood. */
  const part = async (name, run) => {
    try {
      await run();
    } catch (e) {
      check(`${name} ran through`, false, e.message.split('\n')[0]);
      await shot(`failed-${name}`);
    }
  };
  let titles = [];
  let canvas;
  try {
    await p.goto(`${url}?layout=docks`, { waitUntil: 'load' });
    await p.waitForFunction(() => !!window.__3dheat_engine && !!window.__3dheat, null, { timeout: 120_000 });
    const [chooser] = await Promise.all([p.waitForEvent('filechooser', { timeout: 10_000 }), p.evaluate(() => {
      delete window.showOpenFilePicker;
      delete window.showDirectoryPicker;
      return window.__3dheat.modules['ui/shell/openCommands']().then((m) => void m.runOpen(null, 'files'));
    })]);
    await chooser.setFiles([`${DEMO}/tanks.parquet`]);
    await p.waitForFunction(() => !!window.__3dheat.useStore.getState().dataset || !!document.querySelector('[data-testid="load-card-go"]:not([disabled])'), null, { timeout: 120_000 });
    await p.locator('[data-testid="load-card-go"]:not([disabled])').click({ timeout: 2000 }).catch(() => {});
    await p.waitForFunction(() => !!window.__3dheat.useStore.getState().dataset, null, { timeout: 120_000 });
    await p.waitForTimeout(1500);
    await p.click('.dock-top [data-usage="ws:heat"]');
    await p.waitForTimeout(3000);
    // The one-time notice about problem reports, read and closed as anyone would.
    await p.locator('[data-testid="crash-first"] button').first().click({ timeout: 1500 }).catch(() => {});

    await part('area', async () => {
      await drawArea(p, 0.4, 0.45, 0.07, shot);
      const heights = await p.locator(id('area-floor')).count();
      check('a closed polygon asks for its heights', heights === 1);
      await shot('heights');
      await p.click(id('area-whole'));
      const made = await p.evaluate(() => window.__3dheat.modules['volumes/store']().then((m) => m.useVolumeStore.getState().volumes.map((v) => [v.shape.kind, v.shape.points?.length])));
      check('one area with the four corners clicked', made.length === 1 && made[0][1] === 4, JSON.stringify(made));
      await p.click(id('area-done'));
      await p.waitForTimeout(700);
      check('Done opens its card with "Use it as a group"', (await p.locator(`${id('area-group')}:visible`).count()) === 1);
      await shot('card');
    });
    await part('compare', async () => {
      await p.locator(`${id('area-group')} input`).nth(1).click();
      await p.click(id('area-use'));
      await p.locator(id('vs-group')).first().waitFor({ timeout: 8000 });
      // A second group: knocked out in the same area.
      await p.click(id('vs-add-group'));
      await p.locator(id('vs-group')).nth(1).waitFor({ timeout: 5000 });
      const second = p.locator(id('vs-group')).nth(1);
      await second.locator(id('vs-what')).selectOption('lost');
      await second.locator(id('vs-area')).first().click();
      await p.waitForTimeout(2500);
      check('two groups, each with its area', (await p.locator(`${id('vs-area')}.on`).count()) === 2);
      const samples = await p.locator('.vs-sample').allInnerTexts();
      check('each column says how many moments it rests on', samples.length >= 2 && samples.every((s) => /\d/.test(s)), samples.join(' | '));
      check('p, q and size are folded away', (await p.locator(`${id('vs-experts')}[open]`).count()) === 0 && (await p.locator(id('vs-experts')).count()) === 1);
      await shot('compare');
      await p.locator(`${id('vs-experts')} summary`).click();
      await p.waitForTimeout(500);
      await p.locator(id('vs-experts')).scrollIntoViewIfNeeded();
      await shot('experts');
    });
    await part('difference', async () => {
      const top = () => p.evaluate(() => window.__3dheat.useStore.getState().heat.saturation);
      const wide = await top();
      const on = p.locator(id('vs-on-map')).first();
      await on.scrollIntoViewIfNeeded();
      await on.click();
      await p.locator(id('pair-bar')).waitFor({ timeout: 8000 });
      await p.waitForFunction(() => document.querySelectorAll('.pair-count').length === 2, null, { timeout: 30_000 }).catch(() => {});
      const counts = await p.locator('.pair-count').allInnerTexts();
      check('the bar on the map names both groups with their counts', counts.length === 2 && counts.every((c) => /[1-9]/.test(c)), counts.join(' | '));
      await p.waitForTimeout(2500);
      const near = await top();
      check('a handful of moments gets a scale of its own, so it is seen', near < wide / 5, `${wide.toPrecision(3)} -> ${near.toPrecision(3)}`);
      await shot('difference');
      const cut = await p.locator(id('pair-bar')).evaluate((e) => e.scrollWidth > e.clientWidth + 1);
      check('nothing in the bar is cut off', !cut);
      await p.click(id('pair-back'));
      await p.waitForTimeout(500);
      check('back to the heat as it was', (await p.locator(id('pair-bar')).count()) === 0 && (await p.evaluate(() => window.__3dheat.useStore.getState().mode)) !== 'heat-difference');

    });
    // The Charts bar.
    await part('charts', async () => {
      const view = () => p.locator('.stage').boundingBox();
      const tall = (await view()).height;
      await p.click(id('charts-button'));
      await p.locator(id('charts-bar')).waitFor({ timeout: 5000 });
      await p.waitForFunction(() => document.querySelectorAll('[data-testid="charts-card"] canvas').length >= 2, null, { timeout: 60_000 }).catch(() => {});
      titles = await p.locator(`${id('charts-card')} figcaption > span:first-child`).allInnerTexts();
      check('the bar opens with charts of this data', titles.length >= 2, titles.join(' | '));
      const bar = await p.locator(id('charts-bar')).boundingBox();
      const stage = await view();
      check('it is a row of its own and covers nothing of the view', Math.round(stage.y + stage.height) <= Math.round(bar.y) + 1 && stage.height > 250, `${tall} -> ${stage.height}`);
      await p.waitForTimeout(1500);
      await shot('charts');
      canvas = p.locator(`${id('charts-card')} canvas`).first();
      const c = await canvas.boundingBox();
      const says = () => p.locator(id('charts-says')).innerText();
      const quiet = await says();
      await p.mouse.move(c.x + c.width * 0.45, c.y + 12);
      await p.waitForTimeout(900);
      const lit = await says();
      check('pointing at a bar says what the view shows', lit !== quiet, lit);
      check('and sets no filter', (await p.evaluate(() => window.__3dheat.useStore.getState().filters.length)) === 0);
      await p.waitForTimeout(1200);
      await shot('charts-lit');
      await p.mouse.click(c.x + c.width * 0.45, c.y + 12);
      await p.waitForTimeout(300);
      check('a click keeps it as a filter', (await p.evaluate(() => window.__3dheat.useStore.getState().filters.length)) === 1);
      await p.evaluate(() => window.__3dheat.useStore.getState().setFilters([]));
      await p.mouse.move(5, 300);
      await p.waitForTimeout(600);
      check('and leaving puts the view back', (await says()) === quiet);
    });
    await part('sign', async () => {
      await p.locator(id('charts-menu')).first().click();
      await p.click(id('charts-pin'));
      await p.locator('.vsign').first().waitFor({ timeout: 8000 });
      await p.waitForTimeout(1500);
      check('pinned: open in the world, gone from the bar', (await p.locator('.vsign:not(.collapsed):visible').count()) === 1 && (await p.locator(id('charts-card')).count()) === titles.length - 1);
      const board = await p.locator('.vsign:not(.collapsed)').first().boundingBox();
      const room = await p.locator('.stage').boundingBox();
      check('the open sign is whole in the view', board.y >= room.y && board.x >= room.x && board.x + board.width <= room.x + room.width, JSON.stringify(board));
      await shot('sign-open');
      await p.click(id('sign-fold'));
      await p.waitForTimeout(400);
      check('folded: a plate with its name', (await p.locator('.vsign.collapsed:visible').count()) === 1);
      const x = await p.evaluate(() => {
        const e = document.querySelector('.area-tag button');
        const r = e.getBoundingClientRect();
        return e.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
      });
      check('the area tag can still be closed', x);
      await shot('sign-plate');
      await p.locator('.vsign.collapsed .vsign-title').click();
      await p.waitForTimeout(400);
      await p.click(id('sign-to-bar'));
      await p.waitForTimeout(800);
      check('back in the bar', (await p.locator('.vsign').count()) === 0 && (await p.locator(id('charts-card')).count()) === titles.length);
    });
    await part('editor', async () => {
      await p.locator(id('charts-edit')).first().click();
      await p.locator(id('sign-editor')).waitFor({ timeout: 5000 });
      await shot('chart-editor');
    });
    await p.keyboard.press('Escape');
    await part('match', async () => {
      await p.click('.dock-top [data-usage="ws:match"]');
      await p.waitForTimeout(4000);
      check('on Match too, and its button at the same place', (await p.locator(`${id('charts-bar')}:visible`).count()) === 1 && (await p.locator(`${id('charts-button')}:visible`).count()) === 1);
      const bare = await p.locator(`${id('charts-card')}`).allInnerTexts();
      check('the match charts are there', bare.length >= 2, bare.join(' | '));
      const row = await p.locator('.cb-row').evaluate((e) => e.scrollLeft);
      check('the row shows its first card', row === 0, String(row));
      await shot('charts-match');
    });
  } catch (e) {
    check('ran through', false, e.message.split('\n')[0]);
    await shot('failed');
  }
  check('no error on the page', errors.length === 0, errors.join('; '));
  await ctx.close();
}
await b.close();
console.log(failed ? `${failed} failed` : 'all fine');
process.exit(failed ? 1 : 0);
