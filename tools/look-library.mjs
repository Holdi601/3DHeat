/**
 * The Library at a glance, on a synthetic library (no real data), in English and German: every card has a picture,
 * a match and the replay it was made from are one card ("Replay kept"), the filter column holds only groups with
 * something to choose, no card is called by its file name, and no workshop line stands in the window; the same cards
 * in the new layout's Library page. With REAL_DIR (a folder of real converted matches, read only, never written to):
 * the filter by the recording player's own result. Passes or fails by itself; the pictures are for a person who wants
 * to look, and stay on this machine.
 *
 *   node tools/look-library.mjs
 *
 * Builds nothing: it needs `3dheat`, `library-demo` and `fake-converter` in BIN_DIR (`cargo build -p heat3d-server
 * -p heat3d-library` in native/). Starts the Library's API and a dev server of its own (LIB_PORT, APP_PORT), holds
 * the graphics card (task LOCK_TASK) only while the browser is open, and ends everything it started.
 */
import { chromium, GUARD_ARGS, guardedEnv } from './browser-guard.mjs';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { freemem } from 'node:os';
import { join, resolve } from 'node:path';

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
  // Real matches beside the made-up ones: read where they are, nothing written there, not watched.
  const REAL = process.env.REAL_DIR && existsSync(process.env.REAL_DIR) ? process.env.REAL_DIR : null;
  const realRoot = REAL ? (await call('POST', 'roots', { path: REAL, watch: false }))?.id : null;
  const idle = () => call('GET', 'status').then((s) => !s.scan.running && s.scan.deepLeft === 0 && s.items > 40 && s);
  await until('the folders are read', idle, 600_000);
  // The stand-in converter makes matches of the replays (one fails, one needs a library the machine lacks).
  await call('POST', 'convert', { filter: { kind: ['replay'] } });
  await until('the replays are converted', async () => {
    const s = await call('GET', 'status');
    return s.jobs.queued + s.jobs.running === 0 && !s.scan.running && s.scan.deepLeft === 0;
  });
  await wait(1500);
  const status = await call('GET', 'status');

  const every = (await call('GET', 'items?limit=5000')).items;
  const realIdsEarly = new Set(realRoot != null ? ((await call('GET', `ids?root=${realRoot}`)).ids ?? []) : []);
  const folded = await call('GET', 'items?limit=5000&fold=1');
  const ownFacet = (await call('GET', 'facets?fold=1')).own?.filter((x) => x.v) ?? [];
  if (REAL) check('real matches say how they ended for their recorder', ownFacet.length > 0, ownFacet.map((x) => `${x.v} ${x.n}`).join(', '));
  else check('made-up matches name no recorder: no own result is made up', ownFacet.length === 0);
  if (REAL) {
    // The real matches without a result say why, and the maps are named as their files name them.
    const facets = await call('GET', 'facets?fold=1');
    const none = every.filter((i) => realIdsEarly.has(i.id) && i.kind === 'match' && !i.own);
    let early = 0;
    for (const i of none) if ((await call('GET', `item/${i.id}`)).extra?.noResult === 'ends-early') early++;
    check('a real match without a result says that its replay ends before the result', none.length === 0 || early === none.length, `${early} of ${none.length}`);
    const names = facets.mapNames ?? [];
    check('real maps have the name their files carry', names.length > 0 && names.every((n) => !/^(avg|avn|air)_/.test(n.name)), `${names.length} names`);
    // "This is me": a player nobody is (made up) changes nothing; no real name is used or printed here.
    const before = ownFacet.reduce((n, x) => n + x.n, 0);
    const said = await call('POST', 'me', { warthunder: 'nobody-of-this-name-0000' });
    const after = ((await call('GET', 'facets?fold=1')).own ?? []).filter((x) => x.v).reduce((n, x) => n + x.n, 0);
    check('a name that never played gives no own result', said.known === 0 && after === before, `${before} before, ${after} after`);
    await call('POST', 'me', { warthunder: '' });
  }
  const made = every.filter((i) => i.kind === 'match' && i.original);
  check('the stand-in converter made matches that know their replay', made.length >= 2, `${made.length}`);
  const twins = every.filter((i) => i.kind === 'replay' && i.conv === 'current');
  check('a converted replay is not a second entry', twins.length >= 2 && twins.every((r) => !folded.items.some((i) => i.id === r.id)) && folded.total === every.length - twins.length, `${every.length} files, ${folded.total} entries`);
  check('a replay not converted stays an entry', every.some((i) => i.kind === 'replay' && i.conv !== 'current' && folded.items.some((x) => x.id === i.id)));
  const matches = folded.items.filter((i) => i.kind === 'match' || i.kind === 'recording');
  // The made-up ones only: a real match's level is installed in the user's app, not in this scratch folder.
  const realIds = new Set(realRoot != null ? (await call('GET', `ids?root=${realRoot}`)).ids ?? [] : []);
  const madeUp = matches.filter((i) => !realIds.has(i.id));
  const bare = madeUp.filter((i) => !i.thumb && i.thumbOf == null);
  check('nearly every match has a picture (its own or its level\'s)', bare.length <= madeUp.length * 0.1, `${madeUp.length - bare.length} of ${madeUp.length}`);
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
  const browser = await chromium.launch({ onTooBig: (why) => check('the browser stays small', false, why), args: [...GUARD_ARGS, '--enable-gpu', '--ignore-gpu-blocklist', ...(process.platform === 'win32' ? ['--use-angle=d3d11'] : [])] });
  const errors = [];
  try {
    for (const lang of ['en', 'de']) {
      const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 }, locale: lang });
      const page = await ctx.newPage();
      page.on('pageerror', (e) => errors.push(String(e)));
      await page.addInitScript((l) => {
        try {
          localStorage.setItem('heat3d.language', l);
          // The cards, whatever the window's layout starts with; oldest first, which are the made-up matches (a real
          // match's level, and so its picture, is in the user's app and not in this scratch folder).
          localStorage.setItem('heat3d.library', JSON.stringify({ layout: 'grid', thumb: 220, sort: 'started', desc: false, inspector: true }));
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
      const titles = await page.locator('.lib-card:not(.placeholder)').evaluateAll((els) => els.map((e) => [e.querySelector('.lib-title')?.textContent ?? '', e.title]));
      check(`${lang}: no card is called by its file name or "unknown"`, titles.length > 0 && titles.every(([shown, file]) => shown && !/unknown|\.3dheat|\.parquet|\.wrpl/i.test(shown) && shown !== file && shown !== file.replace(/\.[a-z0-9.]+$/i, '')), titles.slice(0, 4).map((x) => x[0]).join(' | '));
      check(`${lang}: no workshop line in the window`, !/\(none\)|\(keine\)|Last look|Letzter Scan|\b0 B\b|0[.,]0 h/.test(`${seen.side}\n${seen.status}`), seen.status.replace(/\s+/g, ' '));
      check(`${lang}: saving a filter is not offered before there is one`, !seen.saveLink);
      await page.screenshot({ path: join(SHOTS, `library-grid-${lang}.png`) });
      // The made matches: one card each, with "Replay kept".
      // Found the way a person would: by the date in its name.
      await page.locator('.lib-search').fill('2026.04');
      await until(`${lang}: "2026.04" finds the matches of that month`, async () => { const n = await page.locator('.lib-card:not(.placeholder)').count(); return n >= 1 && n <= 12 && (await page.locator('.lib-card .lib-mark').count()) >= 1; }, 20_000);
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
      check(`${lang}: the search field keeps its width`, !!box && box.width >= 140, `${box?.width}`);
      await page.screenshot({ path: join(SHOTS, `library-nothing-${lang}.png`) });
      await page.locator('.lib-search').fill('');
      await page.locator('.lib-card:not(.placeholder)').first().waitFor({ timeout: 30_000 });
      // A question names what it asks (RA-35), and a notice stands above the status line, clear of the content (RA-34).
      await page.locator('.lib-root .lib-root-acts button').nth(1).evaluate((b) => b.click()); // shown on hover only
      const asked = await page.locator('.dialog-head h2').first().innerText().catch(() => '');
      check(`${lang}: a question's title says what it asks`, /folder|Ordner/i.test(asked) && !/confirm|bestätigen/i.test(asked), asked);
      await page.screenshot({ path: join(SHOTS, `library-question-${lang}.png`) });
      await page.keyboard.press('Escape');
      await wait(300);
      await page.locator('.lib-root .lib-root-acts button').first().evaluate((b) => b.click());
      const toast = await page.locator('.toast').first().boundingBox({ timeout: 5000 }).catch(() => null);
      check(`${lang}: a notice stands just above the status line`, !!toast && toast.y + toast.height <= 768 - 28 && toast.y >= 768 - 110, toast ? `${Math.round(toast.y)}..${Math.round(toast.y + toast.height)}` : 'none');
      await page.screenshot({ path: join(SHOTS, `library-notice-${lang}.png`) });
      if (REAL) {
        // The own result: its filter is there, and picking "won" leaves only won matches.
        const own = page.locator('.lib-facet', { has: page.locator('[data-usage="ctl:library.facets/library.facet.own"]') });
        check(`${lang}: the filter by the own result is there`, (await own.count()) === 1);
        if (await own.count()) {
          if (!(await own.locator('.lib-check').count())) await own.locator('.lib-facet-head').click();
          await own.locator('.lib-check', { hasText: /^\s*(Won|Gewonnen)/ }).first().click();
          await until(`${lang}: the own result filters`, async () => (await page.locator('.lib-card:not(.placeholder)').count()) > 0 && (await page.locator('.lib-card:not(.placeholder)').count()) === (await page.locator('.lib-card .lib-own').count()), 20_000);
          await page.screenshot({ path: join(SHOTS, `library-own-result-${lang}.png`) });
        }
      }
      // The new layout: its Library page starts with the same cards.
      const docks = await ctx.newPage();
      docks.on('pageerror', (e) => errors.push(String(e)));
      await docks.addInitScript((l) => {
        localStorage.setItem('heat3d.language', l);
        // No layout kept: the page must start with the cards by itself. Oldest first as above.
        localStorage.setItem('heat3d.library', JSON.stringify({ sort: 'started', desc: false }));
      }, lang);
      await docks.goto(`${APP}?layout=docks&lang=${lang}`, { timeout: 300_000, waitUntil: 'domcontentloaded' });
      await docks.locator('.app').first().waitFor({ timeout: 120_000 });
      await docks.evaluate(async () => (await import('/src/library/store.ts')).useLibrary.getState().setOpen(true));
      await until(`${lang}: the new layout's Library starts with picture cards`, () => docks.evaluate(() => [...document.querySelectorAll('.lib-root-view.docked .lib-card img.lib-thumb-img')].filter((i) => i.complete && i.naturalWidth > 0).length >= 8), 60_000);
      await until(`${lang}: the new layout's filter column is filled`, () => docks.evaluate(() => document.querySelectorAll('.lib-side .lib-facet-head').length >= 2), 20_000);
      const side = await docks.evaluate(() => ({ groups: [...document.querySelectorAll('.lib-side .lib-facet-head > span:first-child')].map((x) => x.textContent), more: !!document.querySelector('.lib-more-filters'), table: !!document.querySelector('[data-usage="cmd:lib.groups"]') }));
      check(`${lang}: the same few filters there, the table one click away`, side.groups.length >= 2 && side.groups.length <= 7 && side.more && side.table, side.groups.join(', '));
      // Nothing of the bar is cut off or pushed out of the page: its last button ends inside the window.
      const last = await docks.locator('.lib-root-view.docked .lib-top > *').last().boundingBox();
      check(`${lang}: the new layout's Library bar fits the window`, !!last && last.x + last.width <= 1366 && (await docks.evaluate(() => { const b = document.querySelector('.lib-root-view.docked .lib-top'); return b.scrollWidth <= b.clientWidth + 1; })), last ? `${Math.round(last.x + last.width)}` : 'none');
      await docks.screenshot({ path: join(SHOTS, `library-docks-${lang}.png`) });
      await ctx.close();
    }
    check('no errors in the page', errors.length === 0, errors.slice(0, 2).join(' | '));
  } finally {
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
