#!/usr/bin/env node
/**
 * Abilities and stances in the new layout, on a real page, by real clicks (DELTA4.md, 5 and 6). A hero match: the
 * switch "Abilities" in the row over the view in the place of Explosions, its arrow with the four ticks, Display ›
 * Abilities, "Heat map of abilities" opening the Ability filter as heat. A match on foot: the stance sign in the
 * list, "People and stances", the Stance label tick and Filter › Stance. Made-up data only.
 *
 *   node tools/demo-data.mjs                                  once: the demo tables in tools/.shots/demo
 *   npx vite --port 5297 --strictPort --host 127.0.0.1
 *   node tools/check-abilities.mjs http://127.0.0.1:5297/ [--gpu] [--sizes 1366,1600] [--lang de]
 *
 * Pictures go to the folder in HEAT3D_SHOTS.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from './browser-guard.mjs';

const url = process.argv[2];
if (!url || url.startsWith('--')) {
  console.log('usage: node tools/check-abilities.mjs <dev server address> [--gpu] [--sizes 1366,1600,2560] [--lang de]');
  process.exit(2);
}
const arg = (f, or) => (process.argv.includes(f) ? process.argv[process.argv.indexOf(f) + 1] : or);
const DEMO = resolve(import.meta.dirname, '.shots', 'demo');
const dir = process.env.HEAT3D_SHOTS;
if (dir) mkdirSync(dir, { recursive: true });
const lang = arg('--lang', 'en');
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

/** A page with one demo table open, in Match, paused. */
async function open(width, file) {
  const height = { 1366: 768, 2560: 1440 }[width] ?? 900;
  const ctx = await b.newContext({ viewport: { width, height } });
  await ctx.addInitScript((l) => localStorage.setItem('heat3d.language', l), lang);
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(`${url}?layout=docks`, { waitUntil: 'load' });
  await p.waitForFunction(() => !!window.__3dheat_engine && !!window.__3dheat, null, { timeout: 120_000 });
  const [chooser] = await Promise.all([p.waitForEvent('filechooser', { timeout: 10_000 }), p.evaluate(() => {
    delete window.showOpenFilePicker;
    delete window.showDirectoryPicker;
    return window.__3dheat.modules['ui/shell/openCommands']().then((m) => void m.runOpen(null, 'files'));
  })]);
  await chooser.setFiles([`${DEMO}/${file}`]);
  await p.waitForSelector('[data-testid="load-card-go"]:not([disabled])', { timeout: 60_000 }).then((el) => el.click());
  await p.waitForFunction(() => !!window.__3dheat.useStore.getState().dataset, null, { timeout: 120_000 });
  await p.waitForTimeout(1500);
  await p.click('.dock-top [data-usage="ws:match"]');
  await p.waitForTimeout(2500);
  await p.evaluate(() => {
    const s = window.__3dheat.useStore.getState();
    s.setPlaying(false);
  });
  const id = (t) => `[data-testid="${t}"]`;
  return {
    p, ctx, errors, id,
    wait: (ms) => p.waitForTimeout(ms),
    shot: (name) => (dir ? p.screenshot({ path: `${dir}/abilities-${name}-${width}-${lang}.png` }) : undefined),
    shown: (t) => p.locator(`${id(t)}:visible`).count(),
    team: () => p.evaluate(() => window.__3dheat.useStore.getState().team),
    page: async (name) => {
      await p.evaluate((n) => window.__3dheat.modules['ui/docks/pages']().then((m) => m.openPage(n)), name);
      await p.waitForTimeout(600);
    },
  };
}

async function heroes(width) {
  at = `${width} ${lang} heroes`;
  const { p, ctx, errors, id, wait, shot, shown, team, page } = await open(width, 'heroes.parquet');
  // Half a minute in: the heroes have used some.
  await p.evaluate(() => window.__3dheat.useStore.getState().seek(40));
  await wait(800);
  const row = await p.evaluate(() => [...document.querySelectorAll('.map-row button')].map((x) => x.dataset.testid));
  check('the row has Abilities with its arrow, and no Explosions', row.includes('row-abilities') && row.includes('row-abilities-parts') && !row.includes('row-explosions'), row.join(', '));
  await shot('row');
  await p.click(id('row-abilities-parts'));
  await wait(300);
  // Drawn whole and on top: its middle and the points inside its corners are its own (the + Filter menu once lay under the bar).
  const whole = await p.evaluate(() => {
    const m = document.querySelector('[data-testid="ability-pop"]');
    const b = m?.getBoundingClientRect();
    if (!b) return 'not open';
    const pts = [[0.5, 0.5], [0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => [b.x + 8 + x * (b.width - 16), b.y + 8 + y * (b.height - 16)]);
    const off = pts.filter(([x, y]) => !m.contains(document.elementFromPoint(x, y))).length;
    return off || b.width > 420 || b.right > innerWidth ? `${Math.round(b.x)},${Math.round(b.y)} ${Math.round(b.width)}x${Math.round(b.height)}, covered at ${off}` : '';
  });
  check('its four parts stand in a small card on top, under the arrow', !whole, whole);
  check('the arrow opens five ticks', (await p.locator(`${id('ability-pop')} input[type="checkbox"]`).count()) === 5);
  await shot('ticks');
  await p.click(`${id('ability-names')} input`);
  await wait(200);
  check('a tick sets its part, the list stays open', (await team()).abilityNames === false && (await shown('ability-pop')) === 1);
  await p.click(`${id('ability-names')} input`);
  await p.keyboard.press('Escape');
  await wait(200);
  check('Esc closes it', (await shown('ability-pop')) === 0);
  await p.click(id('row-abilities'));
  await wait(200);
  check('the switch turns them off', (await team()).abilities === false);
  await p.click(id('row-abilities'));
  await wait(200);
  // Display › Abilities.
  await page('display');
  const part = p.locator('[data-section="docks.abilities.title"]');
  check('Display has the part Abilities', (await part.count()) === 1);
  await part.locator('header').click().catch(() => {});
  await wait(300);
  await part.scrollIntoViewIfNeeded().catch(() => {});
  await shot('display');
  await p.click(id('ability-heat-open'));
  await wait(800);
  check('"Heat map of abilities" shows the match as heat with the Ability filter open', (await p.evaluate(() => window.__3dheat.useStore.getState().mode)) !== 'team' && (await shown('filter-edit-ability')) === 1);
  await shot('filter');
  check('no error on the page', !errors.length, errors.join(' | '));
  await ctx.close();
}

async function stances(width) {
  at = `${width} ${lang} stances`;
  const { p, ctx, errors, id, wait, shot, shown, page } = await open(width, 'shooter.parquet');
  await p.evaluate(() => window.__3dheat.useStore.getState().seek(45));
  await wait(800);
  await page('list');
  await shot('stance-players');
  await page('display');
  // The columns past position and time may come in a moment after the rest (a cold page took longer than 800 ms).
  await p.waitForSelector('[data-section="docks.people.title"]', { timeout: 15_000 }).catch(() => {});
  check('Display has "People and stances"', (await p.locator('[data-section="docks.people.title"]').count()) === 1);
  // Labels is folded at first: its header opens it.
  const labels = p.locator('[data-section="replay.labels.title"]');
  if (!(await labels.evaluate((e) => e.classList.contains('open')).catch(() => true))) await labels.locator('header').first().click();
  await wait(300);
  check('Labels offers Stance', (await p.locator(`${id('labels-everyday')} label`).allInnerTexts()).some((x) => /stance|haltung/i.test(x)));
  await shot('stance-display');
  await p.click(id('filter-add'));
  await wait(300);
  check('+ Filter offers Stance', (await shown('filter-stance')) === 1);
  await shot('stance-filter');
  await p.click(id('filter-stance-crouch')).catch(() => check('crouched can be picked', false));
  await wait(400);
  check('crouched is one filter, said in a chip', (await p.evaluate(() => window.__3dheat.useStore.getState().filters.length)) === 1);
  check('no error on the page', !errors.length, errors.join(' | '));
  await ctx.close();
}

try {
  for (const s of arg('--sizes', '1600').split(',')) for (const f of [heroes, stances]) await f(Number(s)).catch((e) => check('ran to its end', false, e.message.split('\n')[0]));
} finally {
  await b.close();
}
console.log(failed ? `${failed} failed` : 'all ok');
process.exit(failed ? 1 : 0);
