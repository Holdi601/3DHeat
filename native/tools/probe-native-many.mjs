/**
 * "Find what stands out" over matches chosen in the Library, in the built app: read one by one by the core, none opened.
 *
 *   node native/tools/probe-native-many.mjs [--exe <3dheat-app.exe>] [--out <folder>] [--port 9488] [--matches 60]
 *   node native/tools/probe-native-many.mjs --folder <folder of recordings> [--most <n>]   measure over own recordings
 *
 * Without --folder it writes made-up matches with effects planted in them (src/insights/standout.synth.ts), a file each.
 * It adds the folder to a library of its own, chooses all, presses the button and follows the search: how long it
 * takes, and at most how much memory the app's processes and the page hold, and how much disk. Then it stops a second
 * search on its way, and starts the app again as if a game ran: the search says that it waits, and stops when told.
 * Only counts are printed, never a name. The window is hidden, the app's data is in --out. Windows only.
 */
import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runnerImport } from 'vite';
import { chromium } from '../../tools/browser-guard.mjs';
import { ownAppEnv, RELAY_OFF } from '../../tools/own-app-env.mjs';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const ROOT = resolve(import.meta.dirname, '..', '..');
const exe = arg('exe', join(process.env.CARGO_TARGET_DIR ?? join(ROOT, 'native', 'target'), 'release', '3dheat-app.exe'));
const out = resolve(arg('out', join(process.env.TEMP ?? '.', 'heat3d-native-many')));
const PORT = Number(arg('port', 9488));
const own = arg('folder', '');
const folder = own ? resolve(own) : join(out, 'matches');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync(folder, { recursive: true });

if (!own) {
  const { module: synth } = await runnerImport(join(ROOT, 'src/insights/standout.synth.ts'), { root: ROOT, configFile: false, logLevel: 'error' });
  const ds = synth.synthMatches({ matches: Number(arg('matches', 60)), seed: 11, plant: synth.ALL_PLANTS });
  const col = (name) => ds.attrs.find((a) => a.name === name);
  const [weapon, vehicle] = [col('weapon'), col('vehicle')];
  const event = ds.attrs.find((a) => a.categories?.some((c) => /kill/i.test(c)));
  const said = (a, i) => (a ? a.categories[a.data[i]] : '');
  const files = new Map();
  for (let i = 0; i < ds.count; i++) {
    const m = ds.sessionId[i];
    if (!files.has(m)) files.set(m, ['match,time,player,team,x,y,z,event,weapon,vehicle']);
    files.get(m).push([`m${m}`, ds.time[i].toFixed(3), `p${ds.personId[i]}`, `t${ds.teamId[i]}`, ds.px[i].toFixed(3), 0, ds.pz[i].toFixed(3), said(event, i), said(weapon, i), said(vehicle, i)].join(','));
  }
  for (const [m, lines] of files) writeFileSync(join(folder, `match-${m}.csv`), lines.join('\n'));
}

let failed = 0;
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failed++;
};
const shell = (cmd) => new Promise((r) => execFile('powershell', ['-NoProfile', '-Command', cmd], { windowsHide: true }, (_, o) => r(String(o))));

/** The app and its page with the Library open. */
async function start(more = {}) {
  const app = spawn(exe, [], {
    env: { ...ownAppEnv(out), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `${RELAY_OFF} --remote-debugging-port=${PORT}`, HEAT3D_HIDDEN_WINDOW: '1', ...more },
    stdio: 'ignore',
  });
  let browser;
  for (const until = Date.now() + 120_000; !browser && Date.now() < until; ) browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`).catch(() => sleep(300).then(() => null));
  if (!browser) {
    app.kill();
    throw new Error('no DevTools port');
  }
  let page;
  for (let i = 0; i < 300 && !page; i++) {
    page = browser.contexts().flatMap((c) => c.pages()).find((p) => /tauri\.localhost|127\.0\.0\.1/.test(p.url()));
    if (!page) await sleep(100);
  }
  await page.waitForFunction(() => !!globalThis.__heat3dNative, null, { timeout: 120_000 });
  await page.evaluate(() => void (location.search = '?library'));
  await page.locator('.lib-status').waitFor({ timeout: 120_000 });
  return { app, page, end: async () => (await browser.close().catch(() => {}), app.kill(), await sleep(1500)) };
}

/** Megabytes held by the app's core, by its page's processes, and by the shelf on the disk. */
async function held(pid) {
  const rows = JSON.parse((await shell('Get-CimInstance Win32_Process -Filter "Name=\'msedgewebview2.exe\' or Name like \'3dheat%\'" | Select-Object ProcessId,ParentProcessId,PrivatePageCount | ConvertTo-Json -Compress')) || '[]');
  const all = Array.isArray(rows) ? rows : [rows];
  const mine = new Set([pid]);
  for (let n = 0; n !== mine.size; ) {
    n = mine.size;
    for (const p of all) if (mine.has(p.ParentProcessId)) mine.add(p.ProcessId);
  }
  const mb = (f) => Math.round(all.filter((p) => mine.has(p.ProcessId) && f(p)).reduce((a, p) => a + Number(p.PrivatePageCount), 0) / 2 ** 20);
  const dir = join(out, 'data', 'search');
  const disk = existsSync(dir) ? readdirSync(dir).reduce((a, f) => a + (statSync(join(dir, f), { throwIfNoEntry: false })?.size ?? 0), 0) : 0;
  return { core: mb((p) => p.ProcessId === pid), page: mb((p) => p.ProcessId !== pid), disk: Math.round(disk / 2 ** 20) };
}

const choose = async (page, most) => {
  const card = page.locator('.lib-card:not(.placeholder)');
  await card.first().click();
  if (most) for (let i = 1; i < most; i++) await page.keyboard.press('Shift+ArrowRight');
  else await page.keyboard.press('Control+A');
  await sleep(500);
};

let a;
try {
  a = await start();
  const { page } = a;
  await page.getByRole('button', { name: 'Add a folder' }).first().click();
  await page.getByPlaceholder('Folder path').fill(folder);
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.locator('.lib-card:not(.placeholder)').first().waitFor({ timeout: 120_000 });
  for (let was = '', same = 0; same < 6; await sleep(1000)) {
    const now = await page.locator('.lib-status').innerText();
    same = now === was ? same + 1 : 0;
    was = now;
  }
  await choose(page, Number(arg('most', 0)));
  const button = page.locator('[data-testid="lib-find"]').first();
  console.log(`     ${(await button.innerText()).trim()}`);
  const base = await held(a.app.pid);
  const t0 = Date.now();
  await button.click();
  const panel = page.locator('[data-testid="lib-findings"]');
  const peak = { core: 0, page: 0, disk: 0 };
  let read = 0;
  for (let said = 0; ; await sleep(own ? 3000 : 300)) {
    const h = await held(a.app.pid);
    for (const k of Object.keys(peak)) peak[k] = Math.max(peak[k], h[k]);
    const text = await panel.innerText();
    if (!/Reading match/.test(text) && !read) read = Date.now() - t0;
    if (!(await page.locator('[data-testid="lib-find-cancel"]').count())) break;
    if (Date.now() - said > 60_000) {
      said = Date.now();
      console.log(`     ${Math.round((said - t0) / 1000)} s: ${/Reading match [^·\n]*|\d+ ?%/.exec(text)?.[0]}; ${JSON.stringify(h)} MB`);
    }
  }
  const ms = Date.now() - t0;
  const n = await panel.locator('.ins-item').count();
  const lines = await panel.locator('.lib-hint, .lib-error').allInnerTexts();
  check(n > (own ? 0 : 3), `${n} findings after ${(ms / 1000).toFixed(1)} s (${(read / 1000).toFixed(1)} s of it reading); ${lines.join(' | ')}`);
  console.log(`     at most ${JSON.stringify(peak)} MB, before it ${JSON.stringify(base)} MB`);
  check((await held(a.app.pid)).disk === 0, 'nothing left on the disk');
  if (!own) {
    await panel.locator('.ins-head').first().click();
    check((await panel.locator('.ins-item.open').count()) === 1, 'a finding opens');
    await panel.screenshot({ path: join(out, 'found.png') });
  }
  await button.click();
  await page.waitForFunction(() => /Reading match ([5-9]|\d\d)/.test(document.querySelector('[data-testid="lib-findings"]')?.innerText ?? ''), null, { timeout: 60_000 });
  await panel.screenshot({ path: join(out, 'reading.png') });
  const t1 = Date.now();
  await page.locator('[data-testid="lib-find-cancel"]').click();
  await panel.waitFor({ state: 'detached', timeout: 5000 });
  const stopped = Date.now() - t1;
  for (let i = 0; i < 40 && (await held(a.app.pid)).disk; i++) await sleep(250);
  check(stopped < 1500 && !(await held(a.app.pid)).disk, `stopped on its way after ${stopped} ms, nothing left on the disk`);
  await a.end();

  a = await start({ HEAT3D_GAME_RUNS: '1' });
  await a.page.locator('.lib-card:not(.placeholder)').first().waitFor({ timeout: 60_000 });
  await choose(a.page, 5);
  await a.page.locator('[data-testid="lib-find"]').first().click();
  const there = a.page.locator('[data-testid="lib-findings"]');
  await a.page.waitForFunction(() => /game/i.test(document.querySelector('[data-testid="lib-findings"]')?.innerText ?? ''), null, { timeout: 60_000 }).catch(() => {});
  const text = await there.innerText();
  check(/game/i.test(text), `with a game running it waits and says so: ${text.split('\n').slice(-1)[0]}`);
  await a.page.locator('[data-testid="lib-find-cancel"]').click();
  await there.waitFor({ state: 'detached', timeout: 5000 });
  check(true, 'and stops when told');
} catch (e) {
  check(false, String(e));
  await a?.page?.screenshot({ path: join(out, 'failed.png') }).catch(() => {});
} finally {
  await a?.end();
}
process.exit(failed ? 1 : 0);
