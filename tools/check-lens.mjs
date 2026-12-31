#!/usr/bin/env node
/**
 * The bar over the view and the row under it, on a real page, by real clicks: what is shown first in the bar, teams
 * or sides through half-time, a filter added from the menu, changed and taken off, the two ends of the colour scale,
 * what is counted, the row "On the map", "only" in the list, the arrows, the graphs of who is followed, the track's
 * colours. The bar stays one line and nothing in it is cut off or lies on its neighbour. Made-up data only.
 *
 *   node tools/demo-data.mjs                                  once: the demo tables in tools/.shots/demo
 *   npx vite --port 5297 --strictPort --host 127.0.0.1
 *   node tools/check-lens.mjs http://127.0.0.1:5297/ [--gpu] [--sizes 1366,1600] [--lang de]
 *
 * Pictures go to the folder in HEAT3D_SHOTS.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from './browser-guard.mjs';

const url = process.argv[2];
if (!url || url.startsWith('--')) {
  console.log('usage: node tools/check-lens.mjs <dev server address> [--gpu] [--sizes 1366,1600,2560] [--lang de]');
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

/** A page with one demo table open. */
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
  const id = (t) => `[data-testid="${t}"]`;
  return {
    p, ctx, errors, id,
    wait: (ms) => p.waitForTimeout(ms),
    shot: (name) => (dir ? p.screenshot({ path: `${dir}/lens-${name}-${width}-${lang}.png` }) : undefined),
    shown: (t) => p.locator(`${id(t)}:visible`).count(),
    state: () => p.evaluate(() => {
      const s = window.__3dheat.useStore.getState();
      return { filters: s.filters, mode: s.mode, team: s.team, labels: s.dataset.teamLabels, heat: { saturation: s.heat.saturation, floor: s.heat.floor }, cam: window.__3dheat_engine.camera?.position?.join?.(',') ?? '', at: window.__3dheat_engine.live.playhead };
    }),
    whole: async (what) => {
      const bad = await p.evaluate(() => {
        const out = [];
        for (const bar of document.querySelectorAll('.dock-lens, .dock-filters, .map-row, .counted, .caption-row')) {
          const r = bar.getBoundingClientRect();
          if (!r.width) continue;
          const kids = [...bar.children].filter((x) => x.getBoundingClientRect().width && getComputedStyle(x).position !== 'fixed');
          for (const k of kids) {
            const q = k.getBoundingClientRect();
            if (q.right > r.right + 1 || q.left < r.left - 1) out.push(`${k.className || k.textContent} ends at ${Math.round(q.right)} in a bar to ${Math.round(r.right)}`);
          }
          for (let i = 1; i < kids.length; i++) {
            const [a, z] = [kids[i - 1].getBoundingClientRect(), kids[i].getBoundingClientRect()];
            if (z.left < a.right - 1 && z.top < a.bottom - 1 && a.top < z.bottom - 1) out.push(`${kids[i].className || kids[i].textContent} lies on ${kids[i - 1].className || kids[i - 1].textContent}`);
          }
        }
        const lens = document.querySelector('.dock-lens')?.getBoundingClientRect();
        if (lens && lens.height > 60) out.push(`the bar is ${Math.round(lens.height)} px high: two lines`);
        return out;
      });
      check(`${what}: the bar is one line and whole`, !bad.length, bad.join('; '));
    },
  };
}

/**
 * A pop-up opened by `opener` is drawn whole and on top: its middle and four points just inside its corners are its
 * own, not the bar's or the side page's over it. Two style sheets of one weight let the later one place a pop-up
 * (`.dock-pop` against `.filter-pop`), and a menu hidden under the bar passed every other check.
 */
async function popWhole(p, opener, sel, what, shot) {
  const button = p.locator(`[data-testid="${opener}"]:visible`).first();
  if (!(await button.count())) return void check(`${what}: its button is there`, false, opener);
  await button.click();
  await p.waitForTimeout(350);
  const r = await p.evaluate((sel) => {
    const m = [...document.querySelectorAll(sel)].find((x) => x.getBoundingClientRect().width);
    if (!m) return { ok: false, why: 'not open' };
    const b = m.getBoundingClientRect();
    const pts = [[0.5, 0.5], [0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => [b.x + 8 + x * (b.width - 16), b.y + 8 + y * (b.height - 16)]);
    const off = pts.filter(([x, y]) => !m.contains(document.elementFromPoint(x, y)));
    const inWindow = b.x >= 0 && b.y >= 0 && b.right <= innerWidth && b.bottom <= innerHeight;
    return { ok: b.height > 40 && !off.length && inWindow, why: `${Math.round(b.x)},${Math.round(b.y)} ${Math.round(b.width)}x${Math.round(b.height)}, covered at ${off.length} of 5 points` };
  }, sel);
  if (shot) await shot(`pop-${opener}`);
  check(`${what} is drawn whole, on top, in the window`, r.ok, r.why);
  await p.keyboard.press('Escape');
  await p.waitForTimeout(150);
  if (await p.locator(sel).first().isVisible().catch(() => false)) await button.click().catch(() => {});
  await p.waitForTimeout(150);
}

async function shooter(width) {
  at = `${width} ${lang}`;
  const { p, ctx, errors, id, wait, shot, shown, state, whole } = await open(width, 'shooter.parquet');
  // ------------------------------------------------------ Match
  await p.click('.dock-top [data-usage="ws:match"]');
  await wait(2500);
  await p.evaluate(() => window.__3dheat.useStore.getState().setPlaying(false));
  await whole('Match');
  await shot('match');
  // The follow chip's cameras: V follows somebody, its pop-up is whole, V again lets go.
  await p.mouse.click(width * 0.35, 300);
  await p.keyboard.press('KeyV');
  await wait(500);
  if (await shown('follow-chip')) await popWhole(p, 'follow-camera', '.follow-pop', 'The follow cameras', shot);
  else check('V follows somebody, so the follow chip is there', false);
  await p.keyboard.press('KeyV');
  await wait(300);
  check('the bar starts with what is shown', (await p.locator('.dock-lens > *').first().getAttribute('data-testid')) === 'dock-scope');
  const row = await p.evaluate(() => [...document.querySelectorAll('.map-row button')].map((x) => x.dataset.testid));
  check('the row offers what the match has, and nothing a fight on foot cannot have', row.includes('row-names') && row.includes('row-shots') && !row.includes('row-heights') && !row.includes('row-explosions'), row.join(', '));
  const names = await p.locator('.replay-label:visible').count();
  await p.click(id('row-names'));
  await wait(300);
  const without = await p.locator('.replay-label:visible').count();
  await p.click(id('row-names'));
  check('one click takes the names off the map', names > 0 && without < names, `${names}, then ${without}`);

  // Teams or sides: past half-time the first team defends.
  const before = await state();
  const sides = await shown('teams-or-sides');
  check('a game of rounds has the switch', sides === 1);
  if (sides) {
    const colours = () => p.evaluate(() => [...document.querySelectorAll('.dock-filters .team > i')].map((x) => x.style.background).join('|'));
    const c0 = await colours();
    await p.click(id('teams-or-sides'));
    await p.waitForFunction((l) => window.__3dheat.useStore.getState().dataset.teamLabels.join() !== l, before.labels.join(), { timeout: 10_000 }).catch(() => {});
    await wait(600);
    const now = await state();
    check('by side the two are attack and defence, in the same two colours', now.labels.join() !== before.labels.join() && (await colours()) === c0, now.labels.join(', '));
    check('the camera and the clock stay', now.cam === before.cam && Math.abs(now.at - before.at) < 0.01);
    await shot('sides');
    await whole('Match by side');
    await p.click(id('teams-or-sides'));
    await wait(600);
    check('the second click brings the teams back', (await state()).labels.join() === before.labels.join());
  }

  // Only this player.
  const row1 = p.locator(`${id('unit-only')}`).first();
  await row1.scrollIntoViewIfNeeded().catch(() => {});
  await row1.click({ force: true }).catch(() => check('the list has "only"', false));
  await wait(400);
  check('"only" is one filter, said in the bar', (await state()).filters.length === 1 && (await shown('filter-chip')) === 1);
  await shot('only');
  await p.click(id('filter-off'));
  await wait(200);
  check('its cross takes it off', (await state()).filters.length === 0);

  // The graphs of who is followed: not for people on foot.
  check('no flight graphs for people on foot', (await shown('graphs')) === 0);

  // ------------------------------------------------------ Heatmap
  await p.click('.dock-top [data-usage="ws:heat"]');
  await wait(1200);
  if ((await state()).mode === 'team') await p.evaluate(() => window.__3dheat.useStore.getState().setMode('heat-simple'));
  await wait(800);
  await whole('Heatmap');
  await shot('heat');
  await p.click(id('counted-made'));
  await wait(600);
  check('one click counts the knock-outs made', (await state()).filters.length === 1 && (await shown('filter-chip')) === 1, await p.locator(id('caption-words')).innerText());
  await shot('counted');
  // Later in the match the knock-outs made are there to count, and the count says of which part of the time.
  await p.evaluate(() => { const s = window.__3dheat.useStore.getState(); s.setPlaying(false); s.seek(75); });
  await wait(1500);
  const later = await p.locator(`${id('caption-count')} b`).innerText().catch(() => '0');
  check('at 1:15 the knock-outs up to then are counted', later.trim() !== '0', await p.locator(id('caption-count')).innerText().catch(() => ''));
  check('the six choices carry their word', (await p.locator('.counted-head').count()) === 1);
  await shot('counted-later');
  await whole('Heatmap, knock-outs made');
  await p.click(id('counted-all'));
  await wait(200);
  check('and everything again', (await state()).filters.length === 0);
  // A filter from the menu.
  await p.click(id('filter-add'));
  await wait(300);
  await shot('add-filter');
  const inView = await p.locator('.filter-pop').boundingBox();
  check('the menu lies in the window', !!inView && inView.x >= 0 && inView.x + inView.width <= width);
  // And over everything: its middle is the menu's own, not the bar's or the side page's over it.
  const onTop = await p.evaluate(() => {
    const m = document.querySelector('.filter-pop');
    const r = m?.getBoundingClientRect();
    return !!r && r.height > 150 && m.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  });
  check('the menu is drawn whole, over the side page', onTop, JSON.stringify(inView));
  // Won and lost, one click each, at its top.
  await p.locator(id('filter-won')).first().click();
  await wait(400);
  const won = (await state()).filters.length;
  await shot('won');
  await p.locator(id('filter-won')).first().click();
  await wait(200);
  check('Won is one click, and one more takes it off', won === 1 && (await state()).filters.length === 0, String(won));
  await p.keyboard.press('Escape');
  await wait(200);
  check('Esc closes it', (await p.locator('.filter-pop').count()) === 0);
  // Every other pop-up of the heat: the time's More, the jump kinds, the Showing picker where the bar folds it, Open.
  await popWhole(p, 'time-more', '.dock-transport .dock-pop[role="dialog"]', 'More about time', shot);
  await popWhole(p, 'jump-kind', '.dock-jump-pop', 'The kinds to jump to', shot);
  if (await shown('show-pick')) await popWhole(p, 'show-pick', '.dock-pop[role="radiogroup"]', 'The Showing picker', shot);
  await popWhole(p, 'dock-open', '.dock-menu', 'The Open menu', shot);
  // The scale.
  const drag = async (end, by) => {
    const h = await p.locator(id(`scale-${end}`)).boundingBox();
    await p.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
    await p.mouse.down();
    await p.mouse.move(h.x + h.width / 2 + by, h.y + h.height / 2, { steps: 5 });
    await p.mouse.up();
    await wait(200);
  };
  const h0 = (await state()).heat;
  await drag('hi', -40);
  const h1 = (await state()).heat;
  await drag('lo', 25);
  const h2 = (await state()).heat;
  check('the right end to the left is brighter, the left end to the right lifts single spots', h1.saturation < h0.saturation && h2.floor > h1.floor && h2.saturation === h1.saturation, JSON.stringify([h0, h1, h2]));
  await shot('scale');
  // Paths, with the way they went.
  await p.evaluate(() => window.__3dheat.useStore.getState().setMode('heat-lines'));
  await wait(1500);
  await whole('Paths');
  await shot('paths');
  check('no error on the page', !errors.length, errors.join(' | '));
  await ctx.close();
}

/** Vehicles, ten matches together, and the air. */
async function vehicles(width) {
  for (const file of ['tanks.parquet', 'air.parquet']) {
    const what = file.split('.')[0];
    at = `${width} ${lang} ${what}`;
    const { p, ctx, errors, id, wait, shot, shown, state, whole } = await open(width, file);
    await p.click('.dock-top [data-usage="ws:match"]');
    await wait(2500);
    await whole('Match');
    check('no switch for sides in a game without them', (await shown('teams-or-sides')) === 0);
    if (what === 'tanks') {
      // Match plays one of the ten at a time: its explosions are on or off, no question whose (that is the heat's figure overlay).
      const state0 = (await state()).team;
      const word = () => p.locator(id('row-explosions')).innerText();
      const on = () => p.locator(`${id('row-explosions')}.on`).count();
      const seen = [[await word(), await on()]];
      for (let i = 0; i < 2; i++) {
        await p.click(id('row-explosions'));
        await wait(500);
        seen.push([await word(), await on()]);
      }
      check('explosions of the match played: on, off, on', state0.explosions !== false && seen.map((x) => x[1]).join('') === '101' && seen[0][0] === seen[2][0], seen.map((x) => x.join(' ')).join(' | '));
    } else check('height lines and speed arrows in the air', (await shown('row-heights')) === 1 && (await shown('row-arrows')) === 1);
    await p.mouse.click(width * 0.35, 300);
    await p.keyboard.press('KeyV');
    await wait(600);
    check('graphs of who is followed', (await shown('graphs')) === 1);
    await p.click(id('graphs')).catch(() => {});
    await wait(400);
    check('open over the time bar', (await shown('graphs-box')) === 1);
    await shot(`graphs-${what}`);
    await whole('Match, followed');
    check('no error on the page', !errors.length, errors.join(' | '));
    await ctx.close();
  }
}

async function race(width) {
  at = `${width} ${lang} race`;
  const { p, ctx, errors, id, wait, shot, whole, shown } = await open(width, 'shooter.parquet');
  await p.evaluate(async () => (await window.__3dheat.modules['ui/race/actions']()).loadDemoLaps());
  await p.click('.dock-top [data-usage="ws:race"]');
  await wait(1500);
  const before = await shown('race-key');
  await p.click(`${id('race-colours')} button:nth-child(3)`);
  await wait(500);
  check('a colour for the track has its key in the view', (await shown('race-key')) === 1, `${before}, then ${await shown('race-key')}`);
  await whole('Race');
  await shot('race');
  check('no error on the page', !errors.length, errors.join(' | '));
  await ctx.close();
}

try {
  for (const s of arg('--sizes', '1600').split(',')) for (const f of [shooter, vehicles, race]) await f(Number(s)).catch((e) => check('ran to its end', false, e.message.split('\n').filter((l) => l && !l.includes('retrying') && !l.includes('×')).slice(0, 3).join(' | ')));
} finally {
  await b.close();
}
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
