#!/usr/bin/env node
/**
 * The new layout's Display parts as ticks (DELTA4.md section 2) and "Right now" on the clicked unit's card (section 4),
 * on a real page, by real clicks: Lines and aids has its everyday ticks (with aircraft also the aircraft lines) and
 * "For"; a tick turns its line on for the chosen units; Display style is Natural or Tactical, with Tactical six ticks;
 * Ranges has three ticks; the card's "Right now" is folded with two values on its header and opens; the jump pop's
 * tick is a small box; with vehicles "Shots and hits" has four "Show hits that" ticks. Made-up data only.
 *
 *   node tools/demo-data.mjs                                  once: the demo tables in tools/.shots/demo
 *   npx vite --port 5273 --strictPort --host 127.0.0.1
 *   node tools/check-display-ticks.mjs http://127.0.0.1:5273/ [--gpu] [--sizes 1366,1600] [--lang de] [--air: the aircraft part alone]
 *
 * Pictures go to the folder in HEAT3D_SHOTS. Exit code 1 when a check fails.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from './browser-guard.mjs';

const url = process.argv[2];
if (!url || url.startsWith('--')) {
  console.log('usage: node tools/check-display-ticks.mjs <dev server address> [--gpu] [--sizes 1366,1600] [--lang de]');
  process.exit(2);
}
const arg = (f, or) => (process.argv.includes(f) ? process.argv[process.argv.indexOf(f) + 1] : or);
const DEMO = resolve(import.meta.dirname, '.shots', 'demo');
const sizes = arg('--sizes', '1366').split(',').map(Number);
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
  args: ['--renderer-process-limit=2', '--num-raster-threads=2', '--host-resolver-rules=MAP *.workers.dev ~NOTFOUND', ...(process.env.HEAT3D_BROWSER_MARK ? [process.env.HEAT3D_BROWSER_MARK] : []), ...(process.argv.includes('--gpu') ? ['--use-angle=d3d11', '--ignore-gpu-blocklist'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'])],
});

/** A page with one demo table open, in Match, paused. */
async function open(width, file) {
  const height = { 1366: 768, 2560: 1440 }[width] ?? 900;
  const ctx = await b.newContext({ viewport: { width, height } });
  await ctx.addInitScript((l) => {
    localStorage.setItem('heat3d.language', l);
    // Pictures for review are taken after the crash-report line is answered (DESIGN.md RA-1).
    localStorage.setItem('heat3d.crash.settings', JSON.stringify({ send: true, told: true }));
    // And not as a first session: the key strip stands in the view only then (DESIGN.md RA-9).
    localStorage.setItem('heat3d.hint.firstSession', '1');
  }, lang);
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
  // Some files ask what to load first; others open at once.
  await p.waitForFunction(() => !!window.__3dheat.useStore.getState().dataset || !!document.querySelector('[data-testid="load-card-go"]:not([disabled])'), null, { timeout: 120_000 });
  await p.locator('[data-testid="load-card-go"]:not([disabled])').click({ timeout: 2000 }).catch(() => {});
  await p.waitForFunction(() => !!window.__3dheat.useStore.getState().dataset, null, { timeout: 120_000 });
  await p.waitForTimeout(1500);
  await p.click('.dock-top [data-usage="ws:match"]');
  await p.waitForTimeout(2500);
  await p.evaluate(() => window.__3dheat.useStore.getState().setPlaying(false));
  const id = (t) => `[data-testid="${t}"]`;
  return {
    p, ctx, errors, id,
    wait: (ms) => p.waitForTimeout(ms),
    shot: (name) => (dir ? p.screenshot({ path: `${dir}/ticks-${name}-${width}-${lang}.png` }) : undefined),
    shown: (t) => p.locator(`${id(t)}:visible`).count(),
    // Unit labels lying on each other, or cut by the view's edge (DESIGN.md RA-5): the pairs and the cut ones, named.
    apart: () =>
      p.evaluate(() => {
        const view = document.querySelector('.stage')?.getBoundingClientRect();
        const boxes = [...document.querySelectorAll('.replay-label')].filter((e) => e.offsetParent && getComputedStyle(e).display !== 'none').map((e) => ({ r: e.getBoundingClientRect(), t: e.textContent.trim().split('\n')[0].slice(0, 20) }));
        const on = [];
        for (let i = 0; i < boxes.length; i++)
          for (let j = i + 1; j < boxes.length; j++) {
            const a = boxes[i].r;
            const b = boxes[j].r;
            if (a.left < b.right - 2 && b.left < a.right - 2 && a.top < b.bottom - 2 && b.top < a.bottom - 2) on.push(`${boxes[i].t} on ${boxes[j].t}`);
          }
        const cut = view ? boxes.filter((b) => b.r.left < view.left - 1 || b.r.right > view.right + 1).map((b) => `${b.t} cut`) : [];
        return [...on, ...cut];
      }),
    replay: (key) => p.evaluate((k) => window.__3dheat.modules['state/replayStore']().then((m) => m.useReplayStore.getState()[k]), key),
    page: async (name) => {
      await p.evaluate((n) => window.__3dheat.modules['ui/docks/pages']().then((m) => m.openPage(n)), name);
      await p.waitForTimeout(600);
    },
    part: async (section) => {
      const part = p.locator(`[data-section="${section}"]`).first();
      await part.waitFor({ timeout: 15_000 }).catch(() => {});
      if (!(await part.evaluate((e) => e.classList.contains('open')).catch(() => true))) await part.locator('header').first().click();
      await p.waitForTimeout(300);
      await part.scrollIntoViewIfNeeded().catch(() => {});
      return part;
    },
    /** Clicks the first unit of the kind into the card. */
    card: async () => {
      await p.evaluate(() =>
        Promise.all([window.__3dheat.modules['ui/replay/units'](), window.__3dheat.modules['state/replayStore']()]).then(([u, r]) => {
          const d = window.__3dheat.useStore.getState().dataset;
          const all = u.unitsOf(d).units.filter((x) => x.kind !== 'weapon');
          // One that is drawn now, so its values say something.
          const live = new Set(window.__3dheat_engine.liveTracks.map((x) => x.person));
          const unit = all.find((x) => x.persons.some((q) => live.has(q))) ?? all[0];
          r.useReplayStore.setState({ selected: unit.key });
        }),
      );
      await p.waitForTimeout(800);
    },
  };
}

async function air(width) {
  at = `${width} ${lang} aircraft`;
  const { p, ctx, errors, id, wait, shot, shown, replay, page, part, card, apart } = await open(width, 'air.parquet');
  await p.evaluate(() => window.__3dheat.useStore.getState().seek(30));
  await page('display');
  await part('replay.aids.title');
  const ticks = await p.locator(`${id('aids-everyday')} label`).allInnerTexts();
  check('Lines and aids: everyday ticks with the aircraft lines', ticks.length === 8, ticks.join(', '));
  const before = (await replay('aids')).vectors;
  await p.locator(`${id('aids-everyday')} label`).first().locator('input').click();
  await wait(200);
  const after = (await replay('aids')).vectors;
  check('a tick turns its line on for the chosen units, or off', before === 'off' ? after === 'selected' : after === 'off', `${before} -> ${after}`);
  check('the rest is folded under "More settings (n)"', (await shown('part-more-aids')) === 1 && !(await p.locator('[data-section="replay.aids.title"] .part-more-body').isVisible()));
  await p.click(id('part-more-aids'));
  await wait(200);
  check('and opens', await p.locator('[data-section="replay.aids.title"] .part-more-body').isVisible());
  await shot('aids');
  // In the new layout the part is "Style and figures" (docks.style.title).
  const look = await part('docks.style.title');
  await look.locator('.seg button').nth(1).click();
  await wait(300);
  check('Display style: Tactical shows six ticks', (await p.locator(`${id('look-everyday')} input`).count()) === 6);
  await shot('look');
  const lookApart = await apart();
  check('no unit label on another or cut by the edge (tactical style)', lookApart.length === 0, lookApart.join(' | '));
  await look.locator('.seg button').first().click();
  await card();
  check('the card has "Right now", folded', (await shown('card-right-now')) === 1 && (await p.locator(`${id('card-right-now')}[aria-expanded="false"]`).count()) === 1 && (await p.locator('.unit-card .uc-grid').count()) === 0);
  const head = await p.locator('.uc-now-values').first().innerText();
  check('its header says two values', head.split(' · ').length === 2, head);
  await shot('card-folded');
  await p.click(id('card-right-now'));
  await wait(400);
  const rows = await p.locator('.unit-card .uc-grid b').count();
  check('it opens to the values', rows >= 4, `${rows}`);
  await shot('card-open');
  const cardApart = await apart();
  check('no unit label on another or cut by the edge', cardApart.length === 0, cardApart.join(' | '));
  await p.click(id('card-right-now'));
  // The jump pop's tick is a small box beside its words (it was as wide as the pop).
  await p.click(id('jump-kind'));
  await wait(300);
  const box = await p.locator(id('jump-camera')).boundingBox();
  const why = await p.locator(id('jump-camera')).evaluate((el) => {
    const c = getComputedStyle(el);
    const rules = [];
    for (const s of document.styleSheets) {
      try {
        for (const r of s.cssRules) if (r.selectorText && el.matches(r.selectorText) && /width|padding|margin/.test(r.style.cssText)) rules.push(r.selectorText);
      } catch {
        // another origin's sheet
      }
    }
    return `width ${c.width}, min ${c.minWidth}, padding ${c.padding}, margin ${c.margin}; ${rules.join(' | ')}`;
  }).catch(() => '');
  check('the jump pop\'s tick is small', !!box && box.width <= 20 && box.height <= 20, box ? `${Math.round(box.width)}x${Math.round(box.height)} (${why})` : 'none');
  await shot('jump');
  await p.keyboard.press('Escape');
  check('no error on the page', !errors.length, errors.join(' | '));
  await ctx.close();
}

async function shooter(width) {
  at = `${width} ${lang} people`;
  const { p, ctx, errors, id, wait, shot, shown, page, part, card } = await open(width, 'shooter.parquet');
  await p.evaluate(() => window.__3dheat.useStore.getState().seek(45));
  await page('display');
  await part('replay.aids.title');
  const ticks = await p.locator(`${id('aids-everyday')} label`).count();
  check('Lines and aids: four ticks without aircraft', ticks === 4, `${ticks}`);
  const ranges = await part('ranges.title');
  await ranges.locator('input[type="checkbox"]').first().check().catch(() => {});
  await wait(400);
  check('Ranges: three ticks', (await p.locator(`${id('ranges-everyday')} input`).count()) === 3);
  await shot('ranges');
  await card();
  check('a person\'s card has "Right now"', (await shown('card-right-now')) === 1);
  const head = await p.locator('.uc-now-values').first().innerText();
  check('its header says values', head.trim().length > 0, head);
  await shot('person-card');
  // One part for the figures: "Style and figures" has them, the Team viewer no longer repeats them in Match.
  const style = await part('docks.style.title');
  const header = await style.locator('header .sec-value').first().innerText().catch(() => '');
  check('the style part says Natural or Tactical on its header', lang !== 'en' || /Natural|Tactical/.test(header), header);
  check('the figures settings are in "Style and figures"', lang !== 'en' || (await style.locator('text=Unit models').count()) >= 1);
  check('and not in the Team viewer', (await p.locator('[data-section="heat.teamPanel.title"] >> text=Unit models').count()) === 0);
  check('no Figures part of its own', (await p.locator('[data-section="units.figures.title"]').count()) === 0);
  // The cut bar with nothing cut lets the view show through (where the level has floors to cut to).
  const rest = await p.evaluate(() => {
    const el = document.querySelector('.cut-bar');
    return el ? { rest: el.classList.contains('rest'), bg: getComputedStyle(el).backgroundColor } : null;
  });
  // The cut bar's head is one row in every language (DESIGN.md R3-16).
  const heads = await p.evaluate(() => {
    const h = document.querySelector('.cut-head');
    const b = h?.querySelector('button');
    return h && b ? [Math.round(h.getBoundingClientRect().height), Math.round(b.getBoundingClientRect().height)] : null;
  });
  if (heads) check('the cut bar head is one row', heads[0] <= heads[1] + 2, heads.join(' vs '));
  // No setting label or part title is cut off on the Display and Analyse pages (DESIGN.md R3-4).
  for (const pg of ['display', 'analyse']) {
    await page(pg);
    const cut = await p.evaluate(() =>
      [...document.querySelectorAll('.section > header > span:first-child, .field .label span, .ticks .tick')]
        .filter((e) => e.offsetParent && e.scrollWidth > e.clientWidth + 1)
        .map((e) => e.textContent.trim().slice(0, 30)),
    );
    check(`no title or label cut off on ${pg}`, cut.length === 0, cut.join(' | '));
  }
  // Nor a word on the transport row ("Ausgeschaltet" lost its end on the jump button at 1366, R3-4).
  const transport = await p.evaluate(() =>
    [...document.querySelectorAll('.dock-transport button span, .dock-transport button')]
      .filter((e) => e.offsetParent && getComputedStyle(e).textOverflow === 'ellipsis' && e.scrollWidth > e.clientWidth + 1)
      .map((e) => e.textContent.trim().slice(0, 30)),
  );
  check('no word cut off on the transport row', transport.length === 0, transport.join(' | '));
  await page('display');
  // From 1600 px the cut ruler's steps carry their names (DESIGN.md R3-6).
  if (width >= 1600 && (await p.locator('.cut-storey').count())) check('the cut ruler names its steps', await p.locator('.cut-storey .long').first().isVisible());
  if (rest) check('the cut bar at rest is on no panel', rest.rest && /rgba\(0, 0, 0, 0\)|transparent/.test(rest.bg), JSON.stringify(rest));
  check('no error on the page', !errors.length, errors.join(' | '));
  await ctx.close();
}

async function tanks(width) {
  at = `${width} ${lang} tanks`;
  const { p, ctx, errors, id, wait, shot, page, part } = await open(width, 'tanks.parquet');
  await page('display');
  const shots = await part('docks.shots.title');
  check('Display has "Shots and hits" with vehicles', (await shots.count()) === 1);
  const ticks = await p.locator(`${id('shots-show')} input`).count();
  check('"Show hits that" has four ticks', ticks === 4, `${ticks}`);
  await p.locator(`${id('shots-show')} input`).nth(3).click();
  await wait(200);
  const hide = await p.evaluate(() => window.__3dheat.useStore.getState().team.hitMarkHide);
  check('a tick takes those hits out', hide > 0, `${hide}`);
  await shot('shots');
  await p.locator(`${id('shots-show')} input`).nth(3).click();
  // Objectives are drawn from the Display page; where the recording has some, their kinds are ticks.
  const obj = p.locator('[data-section="objectives.title"]');
  if (await obj.count()) {
    await part('objectives.title');
    const on = await obj.locator('input[type="checkbox"]').first().isChecked().catch(() => false);
    check('Objectives sit on the Display page, their kinds as ticks', !on || (await p.locator(`${id('objectives-everyday')} input`).count()) >= 2);
    await shot('objectives');
  }
  // Analyse starts with its head row (DESIGN.md R3-14); "What stands out" opens its part.
  await page('analyse');
  check('Analyse has its head row', (await p.locator(`${id('analyse-head')} button`).count()) === 3);
  // The map opens Map check, which says at least whether a level lies under the data (R3-14).
  await p.locator('[data-usage="analyse:map"]').click().catch(() => undefined);
  await p.waitForTimeout(600);
  check('The map opens Map check', await p.locator(id('map-check-level')).isVisible().catch(() => false));
  await p.locator('[data-usage="analyse:standsOut"]').click();
  await wait(500);
  check('"What stands out" opens its part', await p.locator('[data-section="insights.title"]').first().evaluate((e) => e.classList.contains('open')).catch(() => false));
  await shot('analyse');
  check('no error on the page', !errors.length, errors.join(' | '));
  await ctx.close();
}

/** Before anything is loaded: Heatmap and Match are dim and say what to open; Tactics is not (DESIGN.md R3-3). */
async function startTabs(width) {
  at = `${width} ${lang} start`;
  const ctx = await b.newContext({ viewport: { width, height: 900 } });
  await ctx.addInitScript((l) => {
    localStorage.setItem('heat3d.language', l);
    // Pictures for review are taken after the crash-report line is answered (DESIGN.md RA-1).
    localStorage.setItem('heat3d.crash.settings', JSON.stringify({ send: true, told: true }));
    // And not as a first session: the key strip stands in the view only then (DESIGN.md RA-9).
    localStorage.setItem('heat3d.hint.firstSession', '1');
  }, lang);
  const p = await ctx.newPage();
  await p.goto(`${url}?layout=docks`, { waitUntil: 'load' });
  await p.waitForFunction(() => !!window.__3dheat, null, { timeout: 120_000 });
  await p.waitForTimeout(1500);
  // A first start may reload once (the dev server's dependencies, the language): read again after it.
  const settled = async (f) => {
    try {
      return await p.evaluate(f);
    } catch {
      await p.waitForLoadState('load');
      await p.waitForFunction(() => !!window.__3dheat, null, { timeout: 120_000 });
      await p.waitForTimeout(1500);
      return p.evaluate(f);
    }
  };
  const dim = await settled(() => [...document.querySelectorAll('.dock-top .tabs button')].map((b) => `${b.dataset.usage}:${b.classList.contains('empty') ? 'dim' : 'lit'}`));
  check('Heatmap, Race and Match are dim with nothing loaded', ['ws:heat', 'ws:race', 'ws:match'].every((w) => dim.includes(`${w}:dim`)), dim.join(' '));
  check('Tactics is not', dim.includes('ws:plan:lit'), dim.join(' '));
  const title = await p.locator('.dock-top [data-usage="ws:race"]').getAttribute('title');
  check('the hover says what to open', /lap|runde/i.test(title ?? ''), title ?? '');
  // First start: nothing technical around the start page (DESIGN.md RA-2, RA-9, RA-10).
  const around = await p.evaluate(() =>
    ['.dock-lens', '.dock-rail', '.dock-strip', '.sidebar', '.timeline-bar', '.speed-hud', '[data-testid="view-hint"]', '[data-testid="page-ask"]'].filter((q) => [...document.querySelectorAll(q)].some((e) => e.offsetParent)),
  );
  check('the start page stands alone: no page, lens, rails, transport, read-outs or Ask', around.length === 0, around.join(' '));
  if (dir) await p.screenshot({ path: `${dir}/ticks-start-${width}-${lang}.png` });
  // The World map's list page is not empty: it names the places in the data, or says how to get them (R3-5).
  await p.locator('.dock-top [data-usage="ws:globe"]').click().catch(() => undefined);
  await p.waitForTimeout(1500);
  await p.locator('[data-testid="page-list"]').click().catch(() => undefined);
  await p.waitForTimeout(500);
  const places = await p.evaluate(() => [...document.querySelectorAll('.section > header')].filter((h) => h.offsetParent).map((h) => h.textContent.trim()).join(' | '));
  check('the World map list page has its Places part', /places|orte/i.test(places), places.slice(0, 120));
  if (dir) await p.screenshot({ path: `${dir}/ticks-places-${width}-${lang}.png` });
  await ctx.close();
}

try {
  for (const w of sizes) {
    await startTabs(w);
    await air(w);
    if (!process.argv.includes("--air")) await shooter(w);
    if (!process.argv.includes("--air")) await tanks(w);
  }
} finally {
  await b.close();
}
console.log(failed ? `${failed} failed` : 'all ok');
process.exit(failed ? 1 : 0);
