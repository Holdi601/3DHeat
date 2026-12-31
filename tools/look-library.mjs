/**
 * The Library at a glance, on a synthetic library (no real data), in English and German: every card has a picture,
 * a match and the replay it was made from are one card ("Replay kept"), the filter column holds only groups with
 * something to choose, and no workshop line stands in the window. Passes or fails by itself; the pictures are for
 * a person who wants to look.
 *
 *   node tools/look-library.mjs
 *
 * Builds nothing: it needs `3dheat`, `library-demo` and `fake-converter` in BIN_DIR (`cargo build -p heat3d-server
 * -p heat3d-library` in native/). Starts the Library's API and a dev server of its own (LIB_PORT, APP_PORT), holds
 * the graphics card (task LOCK_TASK) only while the browser is open, and ends everything it started.
 */
import { chromium } from 'playwright';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { freemem } from 'node:os';
import { join, resolve } from 'node:path';
import { GUARD_ARGS, guardedEnv, watchBrowser } from './browser-guard.mjs';

const EXE = process.platform === 'win32' ? '.exe' : '';
const BIN_DIR = process.env.BIN_DIR;
if (!BIN_DIR || !existsSync(join(BIN_DIR, `3dheat${EXE}`))) throw new Error('set BIN_DIR to a folder with 3dheat, library-demo and fake-converter');
const API_PORT = Number(process.env.LIB_PORT ?? 5347);
const APP_PORT = Number(process.env.APP_PORT ?? 5348);
const SCRATCH = resolve(process.env.SCRATCH ?? 'look-library-scratch');
const SHOTS = resolve(process.env.SHOTS ?? join(SCRATCH, 'shots'));
const LOCK = process.env.GPU_LOCK; // gpu-lock.py, where the machine shares one graphics card between checks
const LOCK_TASK = process.env.LOCK_TASK ?? 'library-look';
const NEED_FREE_GB = Number(process.env.LOOK_NEED_FREE_GB ?? 8);
mkdirSync(SHOTS, { recursive: true });
const dir = mkdtempSync(join(SCRATCH, 'run-'));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`);
};
// ------------------------------------------------------------ the synthetic library, without a browser
execFileSync(join(BIN_DIR, `library-demo${EXE}`), [dir, '--table', 'native/vectors/build/a.parquet', '--matches', '48'], { stdio: 'inherit' });
const files = join(dir, 'files');
const levels = join(dir, 'data', 'levels');
const env = { ...guardedEnv(dir), HEAT3D_LEVELS: levels, HEAT3D_EXTRACTORS: join(dir, 'data', 'extractors', 'installed.json'), HEAT3D_NO_CONTENT_WATCH: '1', HEAT3D_NO_UPDATE: '1' };
const api = spawn(join(BIN_DIR, `3dheat${EXE}`), ['library', 'serve', '--port', String(API_PORT), '--data', join(dir, 'data')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
api.stderr.on('data', (d) => process.stderr.write(`[library] ${d}`));
const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(APP_PORT), '--strictPort', '--host', '127.0.0.1'], {
  env: { ...env, HEAT3D_LIBRARY_URL: `http://127.0.0.1:${API_PORT}` },
  stdio: ['ignore', 'pipe', 'pipe'],
});
vite.stderr.on('data', (d) => process.stderr.write(`[vite] ${d}`));
let held = false;
const free = () => {
  if (held && LOCK) spawnSync('python', ['-I', LOCK, 'free', LOCK_TASK], { stdio: 'inherit' });
  held = false;
};
process.on('exit', () => {
  api.kill();
  vite.kill();
  free();
});

const API = `http://127.0.0.1:${API_PORT}/__heat3d/library`;
const call = async (method, path, body) => {
  const r = await fetch(`${API}/${path}`, { method, headers: { 'x-heat3d-library': '1', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${await r.text()}`);
  return r.json();
};
const until = async (what, fn, ms = 120_000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {
      /* not yet */
    }
    await wait(300);
  }
  check(what, false, 'timed out');
  return null;
};

let failed = 1;
try {
  await until('the library answers', () => call('GET', 'status'));
  for (const folder of [levels, files]) await call('POST', 'roots', { path: folder, watch: false });
  const idle = () => call('GET', 'status').then((s) => !s.scan.running && s.scan.deepLeft === 0 && s.items > 40 && s);
  await until('the folders are read', idle);
  // The stand-in converter makes matches of the replays (one fails, one needs a library the machine lacks).
  await call('POST', 'convert', { filter: { kind: ['replay'] } });
  await until('the replays are converted', async () => {
    const s = await call('GET', 'status');
    return s.jobs.queued + s.jobs.running === 0 && !s.scan.running && s.scan.deepLeft === 0;
  });
  await wait(1500);
  const status = await call('GET', 'status');

  const every = (await call('GET', 'items?limit=500')).items;
  const folded = await call('GET', 'items?limit=500&fold=1');
  const made = every.filter((i) => i.kind === 'match' && i.original);
  check('the stand-in converter made matches that know their replay', made.length >= 2, `${made.length}`);
  const twins = every.filter((i) => i.kind === 'replay' && i.conv === 'current');
  check('a converted replay is not a second entry', twins.length >= 2 && twins.every((r) => !folded.items.some((i) => i.id === r.id)) && folded.total === every.length - twins.length, `${every.length} files, ${folded.total} entries`);
  check('a replay not converted stays an entry', every.some((i) => i.kind === 'replay' && i.conv !== 'current' && folded.items.some((x) => x.id === i.id)));
  const matches = folded.items.filter((i) => i.kind === 'match' || i.kind === 'recording');
  const bare = matches.filter((i) => !i.thumb && i.thumbOf == null);
  check('nearly every match has a picture (its own or its level\'s)', bare.length <= matches.length * 0.1, `${matches.length - bare.length} of ${matches.length}`);
  // Small on disk: the pictures of the catalogue.
  let bytes = 0;
  const withThumb = folded.items.filter((i) => i.thumb).slice(0, 40);
  for (const i of withThumb) bytes += (await (await fetch(`${API}/thumb/${status.thumbToken}/${i.id}`)).arrayBuffer()).byteLength;
  const mean = withThumb.length ? bytes / withThumb.length : 0;
  check('a picture is small on disk (under 30 KB on average)', withThumb.length > 0 && mean < 30_000, `${(mean / 1000).toFixed(1)} KB over ${withThumb.length}`);

  // The page built before the graphics card is asked for.
  const APP = `http://127.0.0.1:${APP_PORT}/`;
  await until('the dev server answers', async () => (await fetch(APP)).ok, 180_000);
  await fetch(`${APP}src/library/LibraryView.tsx`).catch(() => {});

  if (process.env.LOOK_NO_BROWSER) {
    // The catalogue's part alone (no graphics card needed).
    failed = results.filter((r) => !r.ok).length;
    console.log(`\n${results.length - failed}/${results.length} passed (without the window)`);
    throw new Error('stopped before the window (LOOK_NO_BROWSER)');
  }
  if (LOCK) {
    const ok = await until(
      'the graphics card is free',
      async () => {
        // A browser only with room for it; asking keeps the place in the queue, so ask only when it could start.
        if (freemem() < NEED_FREE_GB * 2 ** 30) {
          process.stdout.write(`[lock] waiting: ${(freemem() / 2 ** 30).toFixed(1)} GB free, ${NEED_FREE_GB} GB needed\n`);
          await wait(40_000);
          return false;
        }
        const r = spawnSync('python', ['-I', LOCK, 'take', LOCK_TASK], { encoding: 'utf8' });
        process.stdout.write(`[lock] ${r.stdout}`);
        if (r.status === 0) return true;
        await wait(40_000);
        return false;
      },
      Number(process.env.LOCK_WAIT_MIN ?? 120) * 60_000,
    );
    if (!ok) throw new Error('no turn at the graphics card');
    held = true;
  }
  if (!LOCK && freemem() < NEED_FREE_GB * 2 ** 30) throw new Error(`${(freemem() / 2 ** 30).toFixed(1)} GB free, ${NEED_FREE_GB} GB needed (LOOK_NEED_FREE_GB)`);
  const browser = await chromium.launch({ args: [...GUARD_ARGS, '--enable-gpu', '--ignore-gpu-blocklist', ...(process.platform === 'win32' ? ['--use-angle=d3d11'] : [])] });
  const stop = watchBrowser(browser, 10, (why) => check('the browser stays small', false, why));
  const errors = [];
  try {
    for (const lang of ['en', 'de']) {
      const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 }, locale: lang });
      const page = await ctx.newPage();
      page.on('pageerror', (e) => errors.push(String(e)));
      await page.addInitScript((l) => {
        try {
          localStorage.setItem('heat3d.language', l);
          // The cards, whatever the window's layout starts with.
          localStorage.setItem('heat3d.library', JSON.stringify({ layout: 'grid', thumb: 220, sort: 'started', desc: true, inspector: true }));
          localStorage.setItem('heat3d.crashNoticeSeen', '1');
        } catch {
          /* no storage */
        }
      }, lang);
      await page.goto(`${APP}?library&lang=${lang}`, { timeout: 300_000, waitUntil: 'domcontentloaded' });
      await page.locator('.lib-card:not(.placeholder)').first().waitFor({ timeout: 300_000 });
      await until(`${lang}: the pictures load`, () => page.evaluate(() => [...document.querySelectorAll('.lib-card img.lib-thumb-img')].filter((i) => i.complete && i.naturalWidth > 0).length >= 6));
      const seen = await page.evaluate(() => {
        const cards = [...document.querySelectorAll('.lib-card:not(.placeholder)')];
        const groups = [...document.querySelectorAll('.lib-side .lib-facet-head > span:first-child')].map((x) => x.textContent);
        return {
          cards: cards.length,
          pictures: cards.filter((c) => c.querySelector('img.lib-thumb-img')).length,
          marks: document.querySelectorAll('.lib-card .lib-mark').length,
          groups,
          side: document.querySelector('.lib-side')?.innerText ?? '',
          status: document.querySelector('.lib-status')?.innerText ?? '',
          saveLink: !!document.querySelector('[data-usage="cmd:lib.saveFilter"]'),
          more: !!document.querySelector('.lib-more-filters'),
        };
      });
      check(`${lang}: most cards in sight show a picture`, seen.cards > 0 && seen.pictures >= seen.cards * 0.8, `${seen.pictures} of ${seen.cards}`);
      check(`${lang}: at most seven filter groups, the rest under "More filters"`, seen.groups.length >= 2 && seen.groups.length <= 7 && seen.more, seen.groups.join(', '));
      check(`${lang}: no workshop line in the window`, !/\(none\)|\(keine\)|Last look|Letzter Scan|\b0 B\b|0[.,]0 h/.test(`${seen.side}\n${seen.status}`), seen.status.replace(/\s+/g, ' '));
      check(`${lang}: saving a filter is not offered before there is one`, !seen.saveLink);
      await page.screenshot({ path: join(SHOTS, `library-grid-${lang}.png`) });
      // The made matches: one card each, with "Replay kept".
      // Found the way a person would: by the date in its name.
      await page.locator('.lib-search').fill('2026.04');
      await wait(1500);
      const kept = await page.locator('.lib-card .lib-mark').count();
      check(`${lang}: a converted match says its replay is kept`, kept >= 1, `${kept}`);
      await page.screenshot({ path: join(SHOTS, `library-replay-kept-${lang}.png`) });
      check(`${lang}: with a filter set, it can be saved`, (await page.locator('[data-usage="cmd:lib.saveFilter"]').count()) === 1);
      await page.locator('.lib-more-filters').click();
      await wait(400);
      await page.screenshot({ path: join(SHOTS, `library-more-filters-${lang}.png`) });
      // A search with no answer says so and offers the way back.
      await page.locator('.lib-search').fill('zzzqqq');
      await until(`${lang}: an empty answer is said in words`, async () => (await page.locator('.lib-nothing button').count()) === 1);
      const box = await page.locator('.lib-search').boundingBox();
      check(`${lang}: the search field keeps its width`, !!box && box.width >= 110, `${box?.width}`);
      await page.screenshot({ path: join(SHOTS, `library-nothing-${lang}.png`) });
      await ctx.close();
    }
    check('no errors in the page', errors.length === 0, errors.slice(0, 2).join(' | '));
  } finally {
    stop();
    await browser.close().catch(() => {});
    free();
  }
  failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed; pictures in ${SHOTS}`);
} catch (e) {
  console.log(`${process.env.LOOK_NO_BROWSER ? 'NOTE' : 'FAIL'} ${e.message}`);
} finally {
  api.kill();
  vite.kill();
  free();
  await wait(500);
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
process.exit(failed ? 1 : 0);
