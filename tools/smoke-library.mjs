/**
 * The Library's smoke test, on a synthetic library (no real data): a first
 * session as a new user would have it. The welcome screen, adding the levels
 * folder and a folder of matches, the grid with its pictures, a filter, a
 * rating by key, converting replays with a stand-in converter (one fails, one
 * needs Oodle), the maps tab (new maps, extract all), search, the list, the
 * Type filter and the view by map and mode (files with old and new names the
 * same, a whole group opened with one click, English and German), the new
 * layout's table and tree at three sizes in both languages, and Open in 3DHeat
 * loading a match into the viewer.
 *
 *   node tools/smoke-library.mjs
 *
 * Builds nothing: it needs the release (or debug) build of `3dheat`,
 * `library-demo` and `fake-converter` in BIN_DIR (default
 * E:/cargo-targets/3dheat-lib/release; `cargo build --release -p heat3d-server
 * -p heat3d-library` in native/). It starts the Library's API and a dev server
 * of its own (ports 5340-5349, 127.0.0.1) and writes screenshots to SHOTS.
 */
import { chromium } from './browser-guard.mjs';
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const EXE = process.platform === 'win32' ? '.exe' : '';
const BIN_DIR = process.env.BIN_DIR ?? ['E:/cargo-targets/3dheat-lib/release', 'E:/cargo-targets/3dheat-lib/debug'].find((d) => existsSync(join(d, `3dheat${EXE}`)));
if (!BIN_DIR) throw new Error('no 3dheat build: cargo build --release -p heat3d-server -p heat3d-library in native/, or set BIN_DIR');
const API_PORT = Number(process.env.LIB_PORT ?? 5341);
const APP_PORT = Number(process.env.APP_PORT ?? 5342);
const SHOTS = process.env.SHOTS ?? join(tmpdir(), 'heat3d-library-shots');
mkdirSync(SHOTS, { recursive: true });
const dir = mkdtempSync(join(tmpdir(), 'heat3d-library-smoke-'));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`);
};

// ------------------------------------------------------------ the synthetic library
execFileSync(join(BIN_DIR, `library-demo${EXE}`), [dir, '--table', 'native/vectors/build/a.parquet', '--matches', '48'], { stdio: 'inherit' });
const files = join(dir, 'files');
const levels = join(dir, 'data', 'levels');
// The library's own data, levels and outputs inside the synthetic folder, never the user's.
const env = { ...process.env, HEAT3D_LEVELS: levels, HEAT3D_EXTRACTORS: join(dir, 'data', 'extractors', 'installed.json'), HEAT3D_NO_CONTENT_WATCH: '1' };
const api = spawn(join(BIN_DIR, `3dheat${EXE}`), ['library', 'serve', '--port', String(API_PORT), '--data', join(dir, 'data')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
api.stderr.on('data', (d) => process.stderr.write(`[library] ${d}`));
const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(APP_PORT), '--strictPort', '--host', '127.0.0.1'], {
  env: { ...process.env, HEAT3D_LIBRARY_URL: `http://127.0.0.1:${API_PORT}`, HEAT3D_LEVELS: levels },
  stdio: ['ignore', 'pipe', 'pipe'],
});
vite.stderr.on('data', (d) => process.stderr.write(`[vite] ${d}`));
const APP = `http://127.0.0.1:${APP_PORT}/`;
for (let i = 0; i < 600; i++) {
  try {
    if ((await fetch(APP)).ok) break;
  } catch {
    /* not up yet */
  }
  await wait(200);
}

// The servers end with this script, however it ends.
process.on('exit', () => {
  api.kill();
  vite.kill();
});
// The machine's own GPU (a software renderer is slow and loads the machine).
const browser = await chromium.launch({ args: ['--renderer-process-limit=2', '--num-raster-threads=2', '--host-resolver-rules=MAP *.workers.dev ~NOTFOUND', '--enable-gpu', '--ignore-gpu-blocklist', ...(process.platform === 'win32' ? ['--use-angle=d3d11'] : [])], timeout: 600_000 });
const page = await (await browser.newContext({ viewport: { width: 1600, height: 1000 } })).newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
const shot = (name) => page.screenshot({ path: join(SHOTS, `${name}.png`) });
const cards = () => page.locator('.lib-card:not(.placeholder)').count();
const until = async (what, fn, ms = 30_000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      if (await fn()) return true;
    } catch {
      /* not yet */
    }
    await wait(250);
  }
  check(what, false, 'timed out');
  return false;
};

try {
  // ---------------------------------------------------------- a first session
  // The dev server's first page compiles every module: give a busy machine time.
  await page.goto(`${APP}?library`, { timeout: 300_000, waitUntil: 'domcontentloaded' });
  await page.getByText('Your replays, in one place').waitFor({ timeout: 300_000 });
  check('a new library greets with Add a folder', await page.getByRole('button', { name: 'Add a folder' }).isVisible());
  await shot('01-welcome');

  for (const folder of [levels, files]) {
    await page.getByRole('button', { name: 'Add a folder' }).first().click();
    await page.getByPlaceholder('Folder path').fill(folder);
    await shot('02-add-folder');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await wait(600);
  }
  await until('the grid fills', async () => (await cards()) >= 20, 60_000);
  // The pictures: the thumbnails loaded as images.
  await until('thumbnails show', () => page.evaluate(() => [...document.querySelectorAll('.lib-card img')].filter((i) => i.complete && i.naturalWidth > 0).length >= 10));
  await shot('03-grid');
  const total = await page.locator('.lib-status').innerText();
  check('the status line counts the items', /\d+ items/.test(total), total.split('\n')[0]);

  // ---------------------------------------------------------- filter
  await page.locator('.lib-check', { hasText: 'War Thunder' }).first().click();
  await until('the game filter narrows the grid', async () => /^(1[0-9]|2[0-9]) items/.test((await page.locator('.lib-status').innerText()).trim()));
  await shot('04-filtered');
  await page.getByRole('button', { name: 'Clear filters' }).click();

  // ---------------------------------------------------------- rate by key, inspector
  await page.locator('.lib-card:not(.placeholder)').first().click();
  await page.keyboard.press('4');
  await until('a rating by key shows on the card', async () => (await page.locator('.lib-card .lib-stars').count()) > 0);
  check('the inspector shows the item', await page.locator('.lib-insp h3').isVisible());
  await shot('05-inspector');

  // ---------------------------------------------------------- convert
  // Kind is a rare filter: under "More filters", closed until asked for.
  await page.locator('.lib-more-filters').click();
  await page.locator('.lib-facet-head', { hasText: 'Kind' }).click();
  await page.locator('.lib-facet .lib-check', { hasText: 'Replay' }).first().click();
  await until('replays listed', async () => (await cards()) >= 5);
  await page.locator('.lib-card:not(.placeholder)').first().click();
  await page.keyboard.press('Control+A');
  await wait(400);
  await page.getByRole('button', { name: /^Convert/ }).first().click();
  await until('the queue opens', () => page.locator('.lib-queue').isVisible());
  await until(
    'every job ends',
    async () => (await page.locator('.lib-job.queued, .lib-job.running').count()) === 0 && (await page.locator('.lib-job').count()) >= 5,
    90_000,
  );
  const done = await page.locator('.lib-job.done').count();
  const failed = await page.locator('.lib-job.failed').count();
  check('converted replays: the good ones done, the bad ones failed', done >= 3 && failed >= 2, `${done} done, ${failed} failed`);
  check('a missing converter or Oodle is said in words', (await page.getByText('Oodle library').count()) > 0);
  await shot('06-queue');
  await page.locator('.lib-queue header button[aria-label="Close"]').click();

  // ---------------------------------------------------------- maps
  await page.getByRole('tab', { name: 'Maps and levels' }).click();
  await page.getByRole('button', { name: 'Check' }).first().click();
  await until('the extractor says what is new', async () => (await page.getByText(/new maps? available/).count()) > 0);
  await shot('07-maps');
  await page.getByRole('button', { name: /^Extract all/ }).first().click();
  await until('extracting all new maps ends', async () => (await page.getByText('Every map is extracted and up to date.').count()) > 0 || (await page.locator('.lib-job.done').count()) >= 4, 60_000);

  // ---------------------------------------------------------- search, list
  await page.getByRole('tab', { name: 'Library' }).click();
  // The Replay filter from the conversions off again.
  if (await page.getByRole('button', { name: 'Clear filters' }).count()) await page.getByRole('button', { name: 'Clear filters' }).click();
  await page.locator('.lib-search').fill('forest');
  await until('search finds the map', async () => (await cards()) > 0 && (await page.locator('.lib-card .lib-meta', { hasText: 'forest_valley' }).count()) > 0);
  await page.keyboard.press('Escape');
  await page.locator('.lib-scroll').click({ position: { x: 5, y: 5 } }).catch(() => {});
  await page.keyboard.press('l');
  await until('the list shows rows', async () => (await page.locator('.lib-lrow:not(.placeholder)').count()) > 0);
  await shot('08-list');
  await page.keyboard.press('g');

  // ---------------------------------------------------------- type, by map and mode
  await page.locator('.lib-search').fill('');
  await wait(500);
  const facet = (name) => page.locator('.lib-facet', { has: page.getByRole('button', { name, exact: false }) });
  await facet('Type').locator('.lib-check', { hasText: 'Premier' }).first().click();
  await until('the type filter shows only its matches', async () => (await cards()) > 0 && (await page.locator('.lib-card .lib-sub', { hasText: 'Premier' }).count()) === (await cards()));
  // A card is called by its match; the file's name is its tooltip.
  const names = await page.locator('.lib-card:not(.placeholder)').evaluateAll((els) => els.map((e) => e.title));
  const titles = await page.locator('.lib-card .lib-title').allInnerTexts();
  check('no card is called by its file name or "unknown"', titles.length > 0 && titles.every((x) => !/_match_|_Competitive_Premier_|unknown/i.test(x)), titles.slice(0, 3).join(' | '));
  check('files with old and with new names have the same type', names.some((n) => /_match_/.test(n)) && names.some((n) => /_Competitive_Premier_/.test(n)), names.join(', '));
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await page.locator('.lib-scroll').click({ position: { x: 5, y: 5 } }).catch(() => {});
  await page.keyboard.press('m');
  await until('the view by map and mode shows the groups', async () => (await page.locator('.lib-group-row').count()) >= 6);
  await wait(500);
  await shot('09-groups');
  // The map names its folder has (`Forest-Valley`) and the game's own (`forest_valley`) are one map.
  const row = page.locator('.lib-group[data-map="forest_valley"] .lib-group-row').first();
  const said = Number(/(\d+) match/.exec(await row.innerText())?.[1]);
  const [together] = await Promise.all([page.context().waitForEvent('page', { timeout: 60_000 }), row.locator('.lib-link').click()]);
  const asked = await together
    .waitForResponse((r) => r.url().endsWith('/library/open'), { timeout: 120_000 })
    .then((r) => r.request().postDataJSON().ids.length)
    .catch(() => 0);
  check('one click opens a whole group in one window', said > 1 && asked === said, `${asked} of ${said}`);
  await together.close();
  await page.evaluate(() => localStorage.setItem('heat3d.language', 'de'));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await until('the groups in German, kept over a reload', async () => (await page.getByText('Alle als Heatmap öffnen').count()) > 0 && (await page.locator('.lib-group-row').count()) >= 6, 120_000);
  await wait(500);
  await shot('10-groups-de');
  await page.locator('.lib-group-name').first().click();
  await until('a group shows its matches', async () => (await cards()) > 0);
  await page.locator('.lib-card:not(.placeholder)').first().click();
  await until('the details offer all like it', async () => (await page.getByText(/dieser Art öffnen/).count()) > 0);
  await shot('11-grid-de');
  await page.keyboard.press('l');
  await wait(400);
  await shot('12-list-de');
  await page.keyboard.press('g');
  await page.evaluate(() => localStorage.setItem('heat3d.language', 'en'));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await until('back in English', async () => (await cards()) > 0, 120_000);

  // ---------------------------------------------------------- the new layout's table
  const docked = await page.context().newPage();
  docked.on('pageerror', (e) => errors.push(String(e)));
  for (const lang of ['en', 'de']) {
    await docked.goto(`${APP}?layout=docks`, { timeout: 300_000, waitUntil: 'domcontentloaded' });
    await docked.evaluate((l) => {
      localStorage.setItem('heat3d.language', l);
      localStorage.removeItem('heat3d.library');
    }, lang);
    await docked.reload({ waitUntil: 'domcontentloaded' });
    await docked.locator('.app').first().waitFor({ timeout: 120_000 });
    await docked.evaluate(async () => (await import('/src/library/store.ts')).useLibrary.getState().setOpen(true));
    // It starts as the same picture cards as the Library window; the table is the other view.
    await until(`the new layout's Library starts with picture cards (${lang})`, () => docked.evaluate(() => [...document.querySelectorAll('.lib-card:not(.placeholder) img.lib-thumb-img')].filter((i) => i.complete && i.naturalWidth > 0).length >= 8), 60_000);
    await docked.screenshot({ path: join(SHOTS, `19-docks-cards-${lang}.png`) });
    await docked.locator('[data-usage="cmd:lib.groups"]').click();
    await until(`the table shows its matches (${lang})`, async () => (await docked.getByTestId('lib-line-mode').count()) > 0 && (await docked.locator('.lib-trow:not(.wait)').count()) > 0, 60_000);
    for (const width of [1366, 1600, 2560]) {
      await docked.setViewportSize({ width, height: width === 1366 ? 768 : width === 1600 ? 900 : 1440 });
      await wait(500);
      const out = await docked.evaluate(() => {
        const wide = innerWidth + 1;
        const stick = [...document.querySelectorAll('.lib-table *, .lib-tree *')].filter((e) => e.getBoundingClientRect().right > wide).map((e) => e.className);
        const cut = [...document.querySelectorAll('.lib-table-head > button')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent);
        return [...stick, ...cut];
      });
      check(`table ${width} ${lang}: nothing sticks out or is cut`, out.length === 0, out.slice(0, 4).join(', '));
      await docked.screenshot({ path: join(SHOTS, `20-table-${width}-${lang}.png`) });
    }
    const moments = await docked.locator('.lib-trow .c-moments').allInnerTexts();
    check(`moments are counts or empty, never a file size (${lang})`, moments.every((m) => /^[\d.,\s]*$/.test(m)), moments.slice(0, 3).join(' | '));
    if (lang === 'de') continue;
    // One map picked: its count, a word on mixed modes, the other maps' boxes off, their links on.
    const box = docked.locator('.lib-tree input[type=checkbox]:not(:disabled), .lib-line input[type=checkbox]:not(:disabled)').first();
    await box.click();
    await until('picking a map says how many', async () => /^\d+ picked/.test((await docked.getByTestId('lib-picked').innerText()).trim()));
    check("other maps' boxes are off", (await docked.locator('.lib-line input[type=checkbox]:disabled, .lib-tree input[type=checkbox]:disabled').count()) > 0);
    check("other maps' links still work", (await docked.locator('.lib-line .lib-link:disabled').count()) === 0);
    await docked.screenshot({ path: join(SHOTS, '21-table-picked.png') });
  }
  await docked.evaluate(() => localStorage.setItem('heat3d.language', 'en'));
  await docked.close();

  // ---------------------------------------------------------- open in 3DHeat
  await page.locator('.lib-search').fill('match_000');
  await until('the match with a table is found', async () => (await cards()) === 1);
  await page.locator('.lib-card:not(.placeholder)').first().click();
  // The Library's own window opens a viewer window: follow it.
  const [viewer] = await Promise.all([
    page.context().waitForEvent('page', { timeout: 60_000 }),
    page.getByRole('button', { name: /^Open in 3DHeat/ }).first().click(),
  ]);
  await viewer.waitForLoadState('domcontentloaded', { timeout: 300_000 });
  const loaded = await (async () => {
    for (let i = 0; i < 240; i++) {
      const handed = await viewer.evaluate(() => document.querySelector('.sidebar')?.textContent ?? '').catch(() => '');
      if (/match_000/.test(handed)) return true;
      await wait(250);
    }
    return false;
  })();
  check('Open in 3DHeat hands the match to the viewer', loaded);
  await viewer.screenshot({ path: join(SHOTS, '13-viewer.png') });
  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (e) {
  check('the smoke test ran through', false, String(e));
  await shot('zz-failure').catch(() => {});
} finally {
  await browser.close();
  api.kill();
  vite.kill();
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    /* a file still held */
  }
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed; screenshots in ${SHOTS}`);
process.exit(failed ? 1 : 0);
