/**
 * A first-time user, end to end, with no network and no game: a fresh data
 * folder with no plugins, the native manager's route served by
 * `cargo run --example serve-fake` (a stand-in GitHub with fake extractors,
 * two fake game plugins, one of them "on this computer"), a dev server of
 * this checkout, and a browser whose `/__heat3d/extractors` requests go to
 * that manager (as the app's own server answers them).
 *
 * The welcome asks "Which games do you play?" with the found game ticked; one
 * click installs it and gets its maps; "Open a replay" opens the file picker.
 * Then Your games: the game installed, a new release asked about first
 * (notes, Update now), Remove; a reload shows no welcome again.
 *
 *   node tools/smoke-plugins.mjs [port]   (default 5288; starts and stops its own servers)
 *
 * Screenshots: tools/.smoke/plugins/*.png.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from './browser-guard.mjs';

const REPO = resolve(import.meta.dirname, '..');
const NATIVE = join(REPO, 'native');
const TARGET = process.env.CARGO_TARGET_DIR ?? join(NATIVE, 'target');
const PORT = Number(process.argv[2] ?? 5288);
const URL_ = `http://127.0.0.1:${PORT}`;
const SCRATCH = join(REPO, 'tools', '.smoke', 'plugins');
const WAIT = 180_000;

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

rmSync(SCRATCH, { recursive: true, force: true });
mkdirSync(join(SCRATCH, 'levels'), { recursive: true });
// The fake game's "install": two maps.
writeFileSync(join(SCRATCH, 'levels', '.fake-install.txt'), 'm1\nm2\n');
// ... and two cars, for its vehicle list.
writeFileSync(join(SCRATCH, 'levels', '.fake-items.txt'), 'car:c1\ncar:c2\n');

const built = spawnSync('cargo', ['build', '-q', '-p', 'heat3d-extractors', '--examples'], { cwd: NATIVE, stdio: 'inherit' });
if (built.status !== 0) throw new Error('cargo build of the examples failed');
const exe = join(TARGET, 'debug', 'examples', `serve-fake${process.platform === 'win32' ? '.exe' : ''}`);
const fake = spawn(exe, [SCRATCH], { stdio: ['ignore', 'pipe', 'inherit'] });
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

const vite = spawn(process.execPath, [join(REPO, 'node_modules', 'vite', 'bin', 'vite.js'), '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], {
  cwd: REPO,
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

const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--renderer-process-limit=2', '--num-raster-threads=2'] });
const shot = (page, name) => page.screenshot({ path: join(SCRATCH, `${name}.png`) });

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  page.setDefaultTimeout(WAIT);
  await page.route('**/__heat3d/extractors**', async (route) => {
    const u = new URL(route.request().url());
    try {
      const res = await route.fetch({ url: MANAGER + u.pathname + u.search, timeout: 0 });
      await route.fulfill({ response: res });
    } catch {
      await route.abort().catch(() => {});
    }
  });
  await page.goto(`${URL_}/`, { timeout: 300_000 });

  await step('first start: the welcome asks which games, the one on this computer ticked', async () => {
    const w = page.getByTestId('welcome');
    await w.waitFor({ timeout: WAIT });
    await w.getByText('Which games do you play?').waitFor();
    expect(await page.getByTestId('welcome-pick-alpha').isChecked(), 'Alpha (found) is not ticked');
    expect(!(await page.getByTestId('welcome-pick-beta').isChecked()), 'Beta (not found) is ticked');
    const names = await w.locator('.games-pick li').allInnerTexts();
    expect(names[0].includes('Alpha Game') && names[0].includes('On this computer'), `the found game is not first: ${names}`);
    await shot(page, '1-welcome');
  });

  await step('one click: installed, its maps extracted, "Open a replay" offered', async () => {
    await page.getByTestId('welcome-install').click();
    await page.getByTestId('welcome-progress').waitFor();
    await page.getByText('Your games are ready.').waitFor({ timeout: WAIT });
    await shot(page, '2-ready');
    const exe = join(SCRATCH, 'data', 'extractors', 'heat3d-alpha', '1.0.0', 'heat3d-alpha', `heat3d-alpha${process.platform === 'win32' ? '.exe' : ''}`);
    expect(existsSync(exe), `no ${exe}`);
    const state = await (await fetch(`${MANAGER}/__heat3d/extractors/plugins`)).json();
    const alpha = state.plugins.find((p) => p.id === 'alpha');
    expect(alpha.installed && alpha.maps.extract?.ok === 2, `maps not extracted: ${JSON.stringify(alpha.maps)}`);
    expect(state.settings.welcomed === true, 'the welcome is not marked answered');
    const chooser = page.waitForEvent('filechooser', { timeout: 20_000 });
    await page.getByTestId('welcome-open-replay').click();
    await chooser;
    expect((await page.getByTestId('welcome-progress').count()) === 0, 'the welcome stayed open');
  });

  await step('Your games: the game installed, the other one to add', async () => {
    await page.getByTestId('start-games').click();
    const card = page.locator('[data-plugin="alpha"]');
    await page.locator('[data-plugin="alpha"][data-status="installed"]').waitFor();
    await card.getByText('Installed 1.0.0').waitFor();
    await page.locator('[data-plugin="beta"][data-status="missing"]').waitFor();
    await page.waitForTimeout(800);
    await shot(page, '3-games');
  });

  await step('the vehicle list: one button on the card gets it, then it says it is up to date', async () => {
    const card = page.locator('[data-plugin="alpha"]');
    const b = page.getByTestId('games-catalogue-alpha');
    await b.waitFor();
    expect((await b.innerText()) === 'Get the vehicle and weapon list', `the button says ${await b.innerText()}`);
    expect((await page.getByTestId('games-models-alpha').count()) === 0, 'a models button for a game without models');
    await b.click();
    await card.getByText('Vehicle and weapon list: up to date').waitFor({ timeout: 60_000 });
    expect(existsSync(join(SCRATCH, 'levels', 'fakegame', 'catalog.json')), 'no catalog.json');
    await shot(page, '3b-catalogue');
  });

  await step('an update is asked about first, then installed', async () => {
    await fetch(`${MANAGER}/__fake/publish?version=1.1.0`, { method: 'POST' });
    await page.getByRole('button', { name: 'Look for updates' }).click();
    await page.locator('[data-plugin="alpha"][data-status="update"]').waitFor();
    await page.getByTestId('games-update-alpha').click();
    await page.getByText('1.0.0 → 1.1.0').waitFor();
    await shot(page, '4-update-ask');
    await page.getByRole('button', { name: 'Update now' }).click();
    await page.locator('[data-plugin="alpha"]').getByText('Installed 1.1.0').waitFor();
  });

  await step('Remove takes it away again', async () => {
    await page.locator('[data-plugin="alpha"]').getByRole('button', { name: 'Remove' }).click();
    await page.locator('.dialog').getByRole('button', { name: 'Remove' }).last().click();
    await page.locator('[data-plugin="alpha"][data-status="found"]').waitFor();
    expect(!existsSync(join(SCRATCH, 'data', 'extractors', 'heat3d-alpha')), 'its folder is still there');
  });

  await step('the welcome comes once: not again after a reload', async () => {
    await page.reload();
    await page.getByTestId('start-screen').waitFor({ timeout: WAIT });
    await page.waitForTimeout(3000);
    expect((await page.getByTestId('welcome').count()) === 0, 'the welcome came again');
  });

  await step('a narrow window: the Games page fits', async () => {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.getByTestId('start-games').click();
    await page.getByTestId('games-page').waitFor();
    const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    expect(!wide, 'the page scrolls sideways');
    await page.waitForTimeout(800); // the dialog's pop-in
    await shot(page, '5-narrow');
  });
} finally {
  await browser.close();
  vite.kill();
  fake.kill();
}
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
