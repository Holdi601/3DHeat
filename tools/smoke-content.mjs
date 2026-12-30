/**
 * New content end to end, as a first-time user meets it, with no network and
 * no game: the manager's route by `cargo run --example serve-fake` (a stand-in
 * GitHub with fake extractors, a scratch data folder, the look for new content
 * started a few seconds after the start), a dev server of this checkout, and a
 * browser whose `/__heat3d/extractors` requests go to that manager. The fake
 * "game" is a folder of the scratch folder; its maps and items are text files.
 *
 * Install an extractor -> the look runs by itself and adds the new maps and
 * list (a card says so) -> "Extract new content automatically" off, a new map
 * -> "New maps for Fake game: 1. Extract now?" -> Extract now -> new cars ->
 * "Update the list" (it replaces a file, so it says so and waits) -> cars this
 * version cannot read: after the update it says so once -> an extract's
 * progress and Cancel -> the
 * Library's status line says "1 new thing for your games" and its list
 * extracts it (a synthetic, empty library answers for the Library's own API)
 * -> Not now stays put away after a reload -> the game running: not looked at.
 *
 *   node tools/smoke-content.mjs [port]   (default 5297; starts and stops its own servers;
 *                                          CARGO_TARGET_DIR is where cargo builds)
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { freemem } from 'node:os';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const REPO = resolve(import.meta.dirname, '..');
const NATIVE = join(REPO, 'native');
const PORT = Number(process.argv[2] ?? 5297);
const URL_ = `http://127.0.0.1:${PORT}`;
const SCRATCH = join(REPO, 'tools', '.smoke', 'content');
const LEVELS = join(SCRATCH, 'levels');
const GAME = join(SCRATCH, 'fake-game');
const EXE = process.platform === 'win32' ? '.exe' : '';
const SHOTS = process.env.SMOKE_SHOTS ?? '';

let failed = 0;
async function step(name, fn) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}: ${e instanceof Error ? e.message : e}`);
  }
}
const expect = (cond, what) => {
  if (!cond) throw new Error(what);
};

// Memory (2026-12-30: this probe's browser grew to 25 GB and nearly took the PC down): it starts
// only with enough free memory, its dev server sees only the scratch levels (never this machine's
// levels folder with hundreds of levels and thousands of models), and a watchdog ends its browser
// above a limit.
const NEED_FREE_GB = Number(process.env.SMOKE_NEED_FREE_GB ?? 25);
const BROWSER_LIMIT_GB = Number(process.env.SMOKE_BROWSER_LIMIT_GB ?? 4);
if (freemem() < NEED_FREE_GB * 2 ** 30) {
  console.log(`skipped: ${(freemem() / 2 ** 30).toFixed(1)} GB free, ${NEED_FREE_GB} GB needed (SMOKE_NEED_FREE_GB)`);
  process.exit(2);
}
const MARK = `--smoke-content-${process.pid}`;
/** Bytes the probe's browser holds now (its processes carry MARK on their command line); 0 where it cannot tell. */
function browserBytes() {
  if (process.platform !== 'win32') return 0;
  try {
    const ps = `(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${MARK}*' } | Measure-Object -Property PrivatePageCount -Sum).Sum`;
    return Number(execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], { encoding: 'utf8', windowsHide: true }).trim()) || 0;
  } catch {
    return 0;
  }
}

rmSync(SCRATCH, { recursive: true, force: true });
mkdirSync(LEVELS, { recursive: true });
mkdirSync(GAME, { recursive: true });
writeFileSync(join(LEVELS, '.fake-install.txt'), 'm1\nm2\n');
writeFileSync(join(LEVELS, '.fake-items.txt'), 'car:c1\ncar:c2\n');

const built = spawnSync('cargo', ['build', '-q', '-p', 'heat3d-extractors', '--examples'], { cwd: NATIVE, stdio: 'inherit' });
if (built.status !== 0) throw new Error('cargo build of the examples failed');
const examples = join(process.env.CARGO_TARGET_DIR ?? join(NATIVE, 'target'), 'debug', 'examples');
const fake = spawn(join(examples, `serve-fake${EXE}`), [SCRATCH], { stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, HEAT3D_CONTENT_TEST_DELAY: '3' } });
const managerPort = await new Promise((res, rej) => {
  let out = '';
  fake.stdout.on('data', (d) => {
    out += d;
    const m = /listening (\d+)/.exec(out);
    if (m) res(Number(m[1]));
  });
  fake.once('exit', () => rej(new Error(`serve-fake ended: ${out}`)));
});
const MANAGER = `http://127.0.0.1:${managerPort}`;
// The first-start welcome ("Which games do you play?") is another smoke test's: seen.
await fetch(`${MANAGER}/__heat3d/extractors/plugins/welcome?done=1`, { method: 'POST' });
let stopping = false;
fake.once('exit', (code, signal) => stopping || console.log(`FAIL the manager stopped (${code ?? signal})`));

const vite = spawn(process.execPath, [join(REPO, 'node_modules', 'vite', 'bin', 'vite.js'), '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], {
  cwd: REPO,
  // Only the scratch levels, no figure or model pack: nothing of this machine is listed or loaded.
  env: { ...process.env, HEAT3D_LEVELS: LEVELS, HEAT3D_FIGURE_PACK: join(SCRATCH, 'none'), HEAT3D_MODEL_PACK: join(SCRATCH, 'none') },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
vite.stdout.on('data', (d) => (log += d));
vite.stderr.on('data', (d) => (log += d));
for (const until = Date.now() + 300_000; ; ) {
  try {
    if ((await fetch(URL_)).ok) break;
  } catch {
    // not up yet
  }
  if (Date.now() > until || vite.exitCode !== null) throw new Error(`dev server did not start:\n${log.slice(-2000)}`);
  await new Promise((r) => setTimeout(r, 500));
}

// No error reports from a probe (the relay blocked).
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--renderer-process-limit=2', '--num-raster-threads=2', '--host-resolver-rules=MAP *.workers.dev ~NOTFOUND', MARK] });
let tooBig = false;
const watchdog = setInterval(() => {
  const b = browserBytes();
  if (b > BROWSER_LIMIT_GB * 2 ** 30 && !tooBig) {
    tooBig = true;
    failed++;
    console.log(`FAIL the browser held ${(b / 2 ** 30).toFixed(1)} GB (limit ${BROWSER_LIMIT_GB} GB, SMOKE_BROWSER_LIMIT_GB): ended`);
    browser.close().catch(() => {});
  }
}, 5000);
const WAIT = 180_000;
let game = null;

try {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  page.setDefaultTimeout(WAIT);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.route('**/__heat3d/extractors**', async (route) => {
    const u = new URL(route.request().url());
    try {
      const res = await route.fetch({ url: MANAGER + u.pathname + u.search, timeout: 0 });
      await route.fulfill({ response: res });
    } catch {
      await route.abort().catch(() => {});
    }
  });
  // The Library's own API (src/library/api.ts): a synthetic, empty library, only so its status line shows.
  const LIBRARY = {
    status: { items: 0, missing: 0, bytes: 0, roots: 0, outdated: 0, unconverted: 2, jobs: { queued: 0, running: 0, failed: 0, paused: false }, scan: { running: false, phase: '', root: null, found: 0, changed: 0, done: 0, deepLeft: 0, last: null }, thumbToken: 't' },
    roots: [],
    items: { total: 0, offset: 0, items: [] },
    ids: { ids: [] },
    facets: { totals: { items: 0, bytes: 0, seconds: 0, from: null, to: null } },
    collections: [],
    jobs: { jobs: [], counts: {}, paused: false, limit: 2, running: 0 },
    extractors: { extractors: [] },
    suggest: { folders: [] },
    levels: { levels: [], extractors: [] },
    settings: { settings: { outputDir: '', libraryDir: '', maxJobs: 2, hashNetwork: false, rescanMinutes: 0, levelsDir: null }, levels: '', dataDir: '', catalogue: '', jobLimit: 2 },
  };
  await page.route('**/__heat3d/library/**', (route) => {
    const what = new URL(route.request().url()).pathname.split('/__heat3d/library/')[1].split('/')[0];
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify(LIBRARY[what] ?? {}) });
  });
  const shot = async (name) => SHOTS && (await page.screenshot({ path: join(SHOTS, `${name}.png`) }));
  const openPanel = async () => {
    await page.goto(`${URL_}/`, { timeout: 300_000 });
    const section = page.locator('.sidebar .section[data-section="extractors.title"]');
    await section.waitFor({ timeout: WAIT });
    if (!(await section.evaluate((el) => el.classList.contains('open')))) await section.locator(':scope > header').click();
    // Each program on its own (the panel's advanced part), where the fake extractors are installed.
    const advanced = section.locator('details.ext-advanced');
    if (!(await advanced.evaluate((el) => el.open))) await advanced.locator('summary').click();
    return section;
  };
  let section = await openPanel();
  const card = page.locator('.cw-host');
  const notice = (text) => card.locator('.cw-notice').filter({ hasText: text });
  const lookNow = async () => {
    const b = section.getByRole('button', { name: 'Look for new things now' });
    await b.waitFor({ timeout: WAIT });
    await page.waitForFunction(() => {
      const el = [...document.querySelectorAll('.cw-bar button')].find((x) => x.textContent === 'Look for new things now');
      return el && !el.disabled;
    });
    await b.click();
  };

  await step('install an extractor: the look runs by itself and adds what is new', async () => {
    await section.locator('[data-extractor="heat3d-beta"]').getByRole('button', { name: 'Install' }).click();
    await section.locator('[data-extractor="heat3d-beta"][data-status="installed"]').waitFor({ timeout: WAIT });
    await notice('3 new things were added for Fake game by itself.').waitFor({ timeout: 90_000 });
    expect(existsSync(join(LEVELS, 'fakegame', 'm1.glb')) && existsSync(join(LEVELS, 'fakegame', 'm2.glb')), 'the new maps were not extracted');
    expect(existsSync(join(LEVELS, 'fakegame', 'catalog.json')), 'the new list was not made');
    await shot('content-1-added');
    await notice('added').getByRole('button', { name: 'OK' }).click();
    await notice('added').waitFor({ state: 'detached' });
  });

  await step('setting off, a new map: "Extract now?" and the button extracts it', async () => {
    await section.getByLabel('Extract new content automatically').uncheck();
    writeFileSync(join(LEVELS, '.fake-install.txt'), 'm1\nm2\nm3\n');
    await lookNow();
    await notice('New maps for Fake game: 1. Extract now?').waitFor();
    expect(!existsSync(join(LEVELS, 'fakegame', 'm3.glb')), 'extracted without asking');
    // The per-program cards are under "Each program on its own (advanced)": open, as a user would.
    const advanced = section.locator('details.ext-advanced');
    if (!(await advanced.evaluate((el) => el.open))) await advanced.locator('summary').click();
    await section.locator('[data-new-content="heat3d-beta"]').getByText('1 new').waitFor();
    await shot('content-2-new-map');
    await notice('New maps').getByRole('button', { name: 'Extract now' }).click();
    for (let i = 0; i < 600 && !existsSync(join(LEVELS, 'fakegame', 'm3.glb')); i++) await page.waitForTimeout(100);
    expect(existsSync(join(LEVELS, 'fakegame', 'm3.glb')), 'Extract now did not extract it');
    await card.locator('.cw-notice').filter({ hasText: 'New maps' }).waitFor({ state: 'detached', timeout: 60_000 });
  });

  await step('new cars: "Update the list" says it replaces a file and waits for the click', async () => {
    await section.getByLabel('Extract new content automatically').check();
    writeFileSync(join(LEVELS, '.fake-items.txt'), 'car:c1\ncar:c2\ncar:c3\ncar:c4\n');
    await lookNow();
    const n = notice('New cars for Fake game: 2');
    await n.waitFor();
    await n.getByText('This replaces files you already have.').waitFor();
    expect(!readFileSync(join(LEVELS, 'fakegame', 'catalog.json'), 'utf8').includes('c3'), 'replaced without asking');
    await shot('content-3-new-cars');
    await n.getByRole('button', { name: 'Update the list' }).click();
    for (let i = 0; i < 600 && !readFileSync(join(LEVELS, 'fakegame', 'catalog.json'), 'utf8').includes('c4'); i++) await page.waitForTimeout(100);
    expect(readFileSync(join(LEVELS, 'fakegame', 'catalog.json'), 'utf8').includes('c4'), 'the list was not updated');
    await card.locator('.cw-notice').filter({ hasText: 'New cars' }).waitFor({ state: 'detached', timeout: 60_000 });
  });

  await step('cars this version cannot read: after "Update the list" the card says so once, without a button', async () => {
    writeFileSync(join(LEVELS, '.fake-items.txt'), 'car:c1\ncar:c2\ncar:c3\ncar:c4\ncar:unreadable1\n');
    await lookNow();
    await notice('New cars for Fake game: 1').getByRole('button', { name: 'Update the list' }).click();
    const again = notice('Fake game was extracted again. 1 thing could not be read by this version of the extractor.');
    await again.waitFor({ timeout: 60_000 });
    expect((await again.getByRole('button', { name: 'Update the list' }).count()) === 0, 'it still offers the same update');
    await shot('content-3a-again');
    await again.getByRole('button', { name: 'OK' }).click();
    await again.waitFor({ state: 'detached' });
  });

  await step('an extract shows how far it is, and Cancel stops it', async () => {
    await section.getByLabel('Extract new content automatically').uncheck();
    // The setting reached the manager before the look (else the look adds the maps by itself).
    for (let i = 0; i < 100 && (await (await fetch(`${MANAGER}/__heat3d/extractors/content`)).json()).autoExtractNew; i++) await page.waitForTimeout(100);
    const many = Array.from({ length: 60 }, (_, i) => `n${i + 1}`).join('\n');
    writeFileSync(join(LEVELS, '.fake-install.txt'), `m1\nm2\nm3\n${many}\n`);
    await lookNow();
    // 60 maps, 0.3 s each: long enough to see it and press Cancel on a slow machine.
    const n = notice('New maps for Fake game: 60');
    await n.getByRole('button', { name: 'Extract now' }).click();
    await n.locator('[data-progress]').filter({ hasText: /Extracting \d+ of 60/ }).waitFor({ timeout: 60_000 });
    await shot('content-3c-progress');
    await n.getByRole('button', { name: 'Cancel' }).click();
    await n.locator('[data-progress]').waitFor({ state: 'detached', timeout: 60_000 });
    expect(!existsSync(join(LEVELS, 'fakegame', 'n60.glb')), 'Cancel did not stop the extract');
  });

  await step('the Library says "1 new thing for your games" and its list extracts it', async () => {
    await section.getByLabel('Extract new content automatically').uncheck();
    writeFileSync(join(LEVELS, '.fake-install.txt'), 'm1\nm2\nm3\nm4\n');
    await lookNow();
    await notice('New maps for Fake game: 1').waitFor();
    await page.goto(`${URL_}/?library`, { timeout: 300_000 });
    const line = page.locator('.lib-status');
    await line.waitFor({ timeout: WAIT });
    const inbox = line.getByRole('button', { name: '1 new thing for your games' });
    await inbox.waitFor({ timeout: 60_000 });
    await line.getByText('2 replays not converted').waitFor(); // next to it, as the user sees it
    await inbox.click();
    const pop = line.locator('.cw-pop');
    await pop.getByText('New maps for Fake game: 1. Extract now?').waitFor();
    await shot('content-3b-library');
    await pop.getByRole('button', { name: 'Extract now' }).click();
    for (let i = 0; i < 600 && !existsSync(join(LEVELS, 'fakegame', 'm4.glb')); i++) await page.waitForTimeout(100);
    expect(existsSync(join(LEVELS, 'fakegame', 'm4.glb')), 'Extract now in the Library did not extract it');
    await inbox.waitFor({ state: 'detached', timeout: 60_000 });
    section = await openPanel();
  });

  await step('"Not now" puts a notice away, also after a reload', async () => {
    await section.getByLabel('Extract new content automatically').uncheck();
    writeFileSync(join(LEVELS, '.fake-install.txt'), 'm1\nm2\nm3\nm4\nm5\n');
    await lookNow();
    await notice('New maps for Fake game: 1').getByRole('button', { name: 'Not now' }).click();
    await card.waitFor({ state: 'detached' });
    section = await openPanel();
    await section.getByRole('button', { name: 'Look for new things now' }).waitFor();
    await page.waitForTimeout(1500);
    expect((await card.count()) === 0, 'the notice came back');
  });

  await step('the game running: the extractor is not even started', async () => {
    copyFileSync(join(examples, `fake-extractor${EXE}`), join(GAME, `game${EXE}`));
    game = spawn(join(GAME, `game${EXE}`), ['sleep', '120'], { stdio: 'ignore' });
    writeFileSync(join(LEVELS, '.fake-install.txt'), 'm1\nm2\nm3\nm4\nm5\nm6\n');
    await lookNow();
    await section.getByText('not looked at, the game was running').waitFor();
    const s = JSON.parse(readFileSync(join(LEVELS, '.heat3d-status', 'heat3d-beta.json'), 'utf8'));
    expect(!s.games[0].new_maps.includes('m6'), 'the extractor ran while the game did');
    await shot('content-4-running');
  });

  await step('no page errors', async () => expect(!errors.length, errors.join('\n')));
} finally {
  clearInterval(watchdog);
  stopping = true;
  game?.kill();
  await browser.close().catch(() => {});
  vite.kill();
  fake.kill();
}
rmSync(SCRATCH, { recursive: true, force: true });
console.log(failed ? `${failed} failed` : 'all ok');
process.exit(failed ? 1 : 0);
