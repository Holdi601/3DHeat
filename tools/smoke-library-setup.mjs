/**
 * A first-time user's way through the Library's folders and new replays, on made-up files only:
 * "Where should your library be?", one folder for everything, a new replay that becomes a match by itself, one game
 * set to the recycle bin, a doubtful match that keeps its original, the same settings seen by the tools (Python),
 * and an older setup whose files are counted and then moved.
 *
 *   BIN_DIR=<folder of 3dheat and fake-converter> node tools/smoke-library-setup.mjs
 *
 * It starts the Library's API and a dev server of its own (LIB_PORT, APP_PORT) in a temporary folder (TMP), never
 * looks at this machine's games (HEAT3D_NO_CONTENT_WATCH), and its recycle bin is a folder. Pictures go to SHOTS.
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from './browser-guard.mjs';

const EXE = process.platform === 'win32' ? '.exe' : '';
const BIN_DIR = process.env.BIN_DIR ?? 'native/target/release';
const API_PORT = Number(process.env.LIB_PORT ?? 5343);
const APP_PORT = Number(process.env.APP_PORT ?? 5344);
const dir = mkdtempSync(join(process.env.TMP_DIR ?? tmpdir(), 'heat3d-setup-smoke-'));
const SHOTS = process.env.SHOTS ?? join(dir, 'shots');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`);
};
const until = async (what, fn, ms = 60_000) => {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < ms) {
    try {
      if ((last = await fn())) return check(what, true);
    } catch (e) {
      last = e.message;
    }
    await wait(250);
  }
  check(what, false, `timed out: ${last}`);
};

const data = join(dir, 'data');
const replays = join(dir, 'Replays of War Thunder');
const old = join(dir, 'old');
const empty = join(dir, 'empty');
for (const d of [SHOTS, empty, join(data, 'extractors'), join(data, 'library'), replays, join(old, 'converted', 'cs2', 'de_alpha')]) mkdirSync(d, { recursive: true });
writeFileSync(join(data, 'extractors', 'installed.json'), JSON.stringify({ extractors: [{ id: 'heat3d-warthunder', version: '0.1.0', command: [join(BIN_DIR, `fake-converter${EXE}`)], produces: ['fake-converter'] }] }));
for (const n of ['whole-older', 'whole-oldest']) writeFileSync(join(replays, `${n}.wrpl`), `made-up replay ${n}`);
// The games the Watcher records while they are played, as it lists them.
writeFileSync(join(data, 'library', 'watcher-games.json'), JSON.stringify({ games: [{ id: 'iracing', name: 'iRacing', found: true }, { id: 'warthunder', name: 'War Thunder', found: true },
  // One that deletes its own replays, with what the Watcher counted.
  { id: 'wows', name: 'World of Warships', found: true, copies: { keeps: 30, files: 31, bytes: 55e6, copies: 61, copiesBytes: 112e6, folder: 'x' } }] }));
const env = {
  ...process.env, HEAT3D_DATA_DIR: data, HEAT3D_EXTRACTORS: join(data, 'extractors', 'installed.json'), HEAT3D_NO_CONTENT_WATCH: '1', HEAT3D_GAME_RUNS: '0', HEAT3D_TEST_TRASH: join(dir, 'bin'),
};
delete env.HEAT3D_LEVELS;
const start = () => {
  const p = spawn(join(BIN_DIR, `3dheat${EXE}`), ['library', 'serve', '--port', String(API_PORT), '--data', data], { env, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
  return p;
};
let api = start();
const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(APP_PORT), '--strictPort', '--host', '127.0.0.1'], {
  // Its own empty folders: never this computer's hundreds of levels and models.
  env: { ...env, HEAT3D_LIBRARY_URL: `http://127.0.0.1:${API_PORT}`, HEAT3D_LEVELS: empty, HEAT3D_FIGURE_PACK: empty, HEAT3D_MODEL_PACK: empty },
  stdio: ['ignore', 'ignore', 'inherit'],
  windowsHide: true,
});
process.on('exit', () => {
  api.kill();
  vite.kill();
});
const APP = `http://127.0.0.1:${APP_PORT}/`;
for (let i = 0; i < 600; i++) {
  if (await fetch(APP).then((r) => r.ok, () => false)) break;
  await wait(200);
}
const ask = (path, method = 'GET', body) => fetch(`http://127.0.0.1:${API_PORT}/__heat3d/library/${path}`, { method, headers: { 'x-heat3d-library': '1', 'content-type': 'application/json' }, body: body && JSON.stringify(body) }).then((r) => r.json());

const browser = await chromium.launch({ args: ['--renderer-process-limit=2', '--num-raster-threads=2', '--host-resolver-rules=MAP *.workers.dev ~NOTFOUND'], timeout: 600_000 });
const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
const shot = (name) => page.screenshot({ path: join(SHOTS, `${name}.png`) });

try {
  // ------------------------------------------------------ the first question
  await page.goto(`${APP}?library`, { timeout: 300_000, waitUntil: 'domcontentloaded' });
  await page.getByRole('heading', { name: 'Where should your library be?' }).waitFor({ timeout: 300_000 });
  check('a new user is not offered folders that hold nothing', (await page.getByText('Use the folders I already have').count()) === 0);
  await page.getByRole('radio').last().check();
  await page.getByRole('textbox', { name: 'One folder for everything' }).fill('library');
  await page.getByText('Please give the whole path').waitFor();
  check('half a path is no folder', await page.locator('.lib-setup').getByRole('button', { name: 'OK', exact: true }).isDisabled());
  const root = join(dir, '3DHeat Library');
  await page.getByRole('textbox', { name: 'One folder for everything' }).fill(root);
  await page.getByText('your converted matches').waitFor();
  await until('the folder is checked', () => page.locator('.lib-setup').getByRole('button', { name: 'OK', exact: true }).isEnabled());
  await shot('setup-01-question');
  await page.locator('.lib-setup').getByRole('button', { name: 'OK', exact: true }).click();
  await until('the folders are made', () => ['Matches', 'Levels', 'Originals'].every((d) => existsSync(join(root, d))));

  // ------------------------------------------------------ the settings per game
  await page.getByRole('tab', { name: 'Settings' }).click();
  await page.getByRole('heading', { name: 'New replays' }).waitFor();
  const wt = page.locator('[data-game="warthunder"]');
  if (!(await wt.count())) await page.getByRole('button', { name: /more games? not found/ }).click();
  await wt.getByRole('button', { expanded: false }).click();
  await wt.getByPlaceholder('Another folder with its replays').fill(replays);
  await wt.getByRole('button', { name: 'Add', exact: true }).first().click();
  await wt.getByText(replays).waitFor();
  await shot('setup-02-a-game');

  const match = (n) => join(root, 'Matches', 'War Thunder', 'fake_map', `${n}.3dheat`);
  // What was there before converting came on is offered in one line under the switch, and taken in on a yes.
  const offer = page.locator('.lib-new-older');
  await offer.waitFor({ timeout: 30_000 });
  check('older replays are offered', (await offer.innerText()).startsWith('2 older War Thunder replays are waiting'));
  await page.locator('.lib-new-default').scrollIntoViewIfNeeded();
  await shot('setup-02b-older');
  check('and wait for the answer', !existsSync(join(root, 'Matches', 'War Thunder')));
  await offer.getByRole('button', { name: 'Convert', exact: true }).click();
  await until('they become matches', () => existsSync(match('whole-older')) && existsSync(match('whole-oldest')), 90_000);
  await until('and are offered no more', async () => (await offer.count()) === 0);

  writeFileSync(join(replays, 'whole-first.wrpl'), 'made-up replay');
  await until('a new replay becomes a match by itself', () => existsSync(match('whole-first')), 90_000);
  check('its original stays', existsSync(join(replays, 'whole-first.wrpl')));

  // Deleting: asked for by hand, for this game.
  await wt.getByRole('combobox').selectOption('delete');
  await page.getByText('Put original War Thunder replays into the recycle bin').waitFor();
  await shot('setup-03-delete-asked');
  await page.getByRole('button', { name: 'Recycle bin', exact: true }).click();
  await until('the row says it', async () => (await wt.innerText()).includes('originals go to the recycle bin'));
  await wait(50);
  for (const n of ['whole-second', 'silent-third', 'bad-fourth']) writeFileSync(join(replays, `${n}.wrpl`), `made-up replay ${n}`);
  await until('a whole match lets its original go', () => existsSync(join(dir, 'bin', 'whole-second.wrpl')) && !existsSync(join(replays, 'whole-second.wrpl')), 90_000);
  await until('the doubtful and the failed one are shown with their reason', async () => {
    const text = await page.locator('.lib-new-notes').innerText();
    return text.includes('silent-third') && text.includes('bad-fourth') && text.includes('does not check its own work');
  });
  check('and keep their originals, as does the one from before', ['whole-first', 'silent-third', 'bad-fourth'].every((n) => existsSync(join(replays, `${n}.wrpl`))));
  await page.locator('.lib-new-notes').scrollIntoViewIfNeeded();
  await shot('setup-04-notes');
  check('every step is in the log', readFileSync(join(data, 'library', 'originals.jsonl'), 'utf8').includes('"deleted"'));

  // A second window (the Watcher's, in Python) changes something else: both changes stay, and this page shows it.
  execFileSync(process.env.PYTHON ?? 'python', ['-c', 'from app import library; library.change({"replays": {"games": {"cs2": {"watch": False}}}})'], { cwd: 'tools/extractor-kit', env, windowsHide: true });
  const s = await ask('settings');
  check('two windows, one file', s.settings.replays.games.cs2.watch === false && s.settings.replays.games.warthunder.after === 'delete');
  await wt.getByRole('button', { name: 'Back to the default' }).click();
  await until('back to the default', async () => (await ask('settings')).settings.replays.games.warthunder.after === undefined);
  check('its folder stays', (await ask('settings')).settings.replays.games.warthunder.folders.length === 1);
  // Copies for a game that deletes its own replays: off at first, one switch for all, and a game may say no.
  const ws = page.locator('[data-game="wows"]');
  if (!(await ws.count())) await page.getByRole('button', { name: /more games? not found/ }).click();
  await ws.getByRole('button', { expanded: false }).click();
  const copy = ws.getByLabel('Keep a copy of every replay in the library');
  check('copies are off at first', !(await copy.isChecked()));
  await page.getByLabel(/Keep a copy of the replays of games that delete them/).click(); // ticked when the settings file says so
  await until('one switch turns them on', () => copy.isChecked());
  check('what they take is said', (await ws.innerText()).includes('61 files are kept'));
  await ws.scrollIntoViewIfNeeded();
  await shot('setup-05b-copies');
  await copy.click();
  await until('a game may say no', async () => (await ask('settings')).settings.replays.games.wows?.copy === false);
  check('War Thunder is not asked here', (await wt.getByLabel('Keep a copy of every replay in the library').count()) === 0);
  await page.evaluate(() => document.querySelector('.lib-new')?.scrollIntoView());
  await shot('setup-05-games');
  await page.getByRole('tab', { name: 'Library', exact: true }).click();
  await until('the matches are in the Library', async () => (await ask('items')).items.filter((i) => i.kind === 'match').length >= 3);
  await wait(1500);
  await shot('setup-06-library');

  // ------------------------------------------------------ somebody with folders of their own
  api.kill();
  await wait(500);
  rmSync(join(data, 'library'), { recursive: true, force: true });
  for (let k = 0; k < 5; k++) writeFileSync(join(old, 'converted', 'cs2', 'de_alpha', `m${k}.3dheat`), readFileSync(match('whole-first')));
  mkdirSync(join(data, 'library'), { recursive: true });
  writeFileSync(join(data, 'library', 'settings.json'), JSON.stringify({ outputDir: join(old, 'converted'), levelsDir: join(old, 'levels') }));
  api = start();
  for (let i = 0; i < 100 && !(await ask('status').then(() => true, () => false)); i++) await wait(100);
  await page.goto(`${APP}?library`, { waitUntil: 'domcontentloaded' });
  await page.getByText('Use the folders I already have').waitFor();
  check('their own folders are the first choice', await page.getByRole('radio').first().isChecked());
  await shot('setup-07-existing');
  // The same with their drive full: said, and the drive with room is ticked, with the reason.
  const again = async (full) => {
    api.kill();
    await wait(500);
    if (full) env.HEAT3D_TEST_FULL = old;
    else delete env.HEAT3D_TEST_FULL;
    api = start();
    for (let i = 0; i < 100 && !(await ask('status').then(() => true, () => false)); i++) await wait(100);
    await page.goto(`${APP}?library`, { waitUntil: 'domcontentloaded' });
    await page.getByText('Use the folders I already have').waitFor();
  };
  await again(true);
  const answer = await ask('setup');
  check('a full drive is said', (await page.getByText('This drive is nearly full').count()) === answer.here.length);
  check('the drive with room is ticked', (await page.getByRole('radio').nth(1).isChecked()) === answer.better);
  if (answer.better) await page.getByText(`suggests drive ${answer.propose.slice(0, 2)} because it has the most room`).waitFor();
  await shot('setup-07b-full-drive');
  await again(false);
  const root2 = join(dir, 'Second library');
  await page.getByRole('radio').nth(1).check();
  await page.getByRole('textbox', { name: 'One folder for everything' }).fill(root2);
  await until('the second folder is checked', () => page.locator('.lib-setup').getByRole('button', { name: 'OK', exact: true }).isEnabled());
  await page.locator('.lib-setup').getByRole('button', { name: 'OK', exact: true }).click();
  await page.getByText('Move your files into the new library?').waitFor();
  check('nothing moved before it is asked for', existsSync(join(old, 'converted', 'cs2', 'de_alpha', 'm0.3dheat')));
  await page.getByText('5 files').first().waitFor();
  await shot('setup-08-move-asked');
  await page.getByRole('button', { name: 'Move them' }).click();
  await page.getByText('Your files are moved').waitFor();
  await shot('setup-09-moved');
  check('they lie under the game by its name', readdirSync(join(root2, 'Matches', 'Counter-Strike 2', 'de_alpha')).length === 5);
  // The same in German: nothing is cut off.
  await page.evaluate(() => localStorage.setItem('heat3d.language', 'de'));
  await page.goto(`${APP}?library`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('tab', { name: 'Einstellungen' }).click();
  await page.locator('[data-game="warthunder"]').getByRole('button', { expanded: false }).click();
  const wide = await page.locator('.lib-new').evaluate((e) => [...e.querySelectorAll('*')].filter((x) => x.scrollWidth > x.clientWidth + 1 && getComputedStyle(x).overflowX === 'visible' && x.clientWidth > 0 && getComputedStyle(x).display !== 'inline').map((x) => x.className || x.tagName));
  check('German: nothing sticks out', wide.length === 0, wide.slice(0, 5).join(', '));
  await shot('setup-10-german');
  check('no error in the page', errors.length === 0, errors[0]);
} catch (e) {
  await shot('setup-error').catch(() => {});
  check('the way through', false, String(e).slice(0, 600));
} finally {
  await browser.close();
  api.kill();
  vite.kill();
}
console.log(`${results.filter(Boolean).length}/${results.length} passed; pictures in ${SHOTS}`);
process.exit(results.every(Boolean) ? 0 : 1);
