/**
 * Multiplayer across the desktop app and the browser, on this PC, as people use it:
 *
 * - Case A: the app hosts. Its session panel's "Host a session from this PC" starts the session
 *   server inside the app and the app's window is the host; two browser members (their own
 *   profiles) join by the host's invite links, one with a password through the waiting room.
 * - Case B: `3dheat serve` hosts with a browser as the host; the app joins as a member through
 *   its session panel (the server's address, a password, the waiting room).
 *
 * Both ways (host -> members, member -> host and the others) it checks: the data and the map
 * the host loads (sharing: Allow all / Choose parts / Do not share, the members' download
 * question, loading by itself), modes, settings and filters with sync on and off (Apply too /
 * Ignore / Ignore all, back to my view), playback and its time, marks (Erase mine / Erase all),
 * the 3D pointer, notes and analyses (shared and private, two typing at once), dashboards,
 * look here and follow (yes / no / release, free look, the eye), roles, video for a member,
 * Paint / Cloud on the app's native viewport with the members' heat the same, and a member
 * coming back after its connection dropped.
 *
 *   node tools/smoke-session-cross.mjs [--case A|B|AB] [--only roles,sync,...] [--shots DIR]
 *        [--exe 3dheat-app.exe] [--serve 3dheat.exe] [--demo DIR] [--out DIR] [--headed]
 *        [--lock FILE] [--mem-limit MB] [--mem-total MB] [--mem-trace] [--swiftshader]
 *
 * `--lock`: waits for and holds a file while the browsers and the app run (one such run per
 * machine). The probe's memory (each browser group and the app, with WebView2) is read every
 * few seconds; past `--mem-limit` (5000 MB a group) or `--mem-total` (8000 MB) it stops
 * everything and fails. Each browser member runs in a browser of its own: two drawing pages in
 * one headless browser on SwiftShader grow its GPU process by about 100 MB a second.
 *
 * While DevTools is attached, the app's WebView2 browser process grows by about 85 MB a second
 * as long as the app plays in team mode, and drops back once DevTools lets go (`--only appleak`
 * shows it): the probe keeps the app's playback short. `--only plantiming` times the host's
 * switches to the tactics board.
 *
 * The app: the release build with the page's `dist` in `<target>/release/web` (as the other
 * native probes run it), started with WebView2's DevTools port; its data, Library and session
 * state in a folder of their own. Members: headless Chromium on the graphics card (software GL
 * with `--swiftshader`) on the pages the session server serves - the same build as the app's. Windows. Exits 1 when a check fails.
 */
import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const target = process.env.CARGO_TARGET_DIR ?? resolve(import.meta.dirname, '..', 'native', 'target');
const EXE = resolve(arg('exe', join(target, 'release', '3dheat-app.exe')));
const SERVE = resolve(arg('serve', join(target, 'release', '3dheat.exe')));
const CASES = arg('case', 'AB').toUpperCase();
const SHOTS = arg('shots', '');
const OUT = resolve(arg('out', join(process.env.TEMP ?? '.', 'heat3d-session-cross')));
const DEMO = resolve(arg('demo', join(import.meta.dirname, '.shots', 'demo')));
const HEADED = process.argv.includes('--headed');
const SWIFTSHADER = process.argv.includes('--swiftshader');
const PASSWORD = 'cross smoke password 1234';
const APP_PORT = 7878;
if (!existsSync(join(DEMO, 'tanks.parquet'))) throw new Error(`no demo data in ${DEMO}: node tools/demo-data.mjs ${DEMO}`);
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
let caseName = '';
const check = (name, ok, detail = '') => {
  results.push({ name: `${caseName} ${name}`, ok: !!ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} [${caseName}] ${name}${detail && !ok ? ` - ${String(detail).slice(0, 400)}` : ''}`);
  return !!ok;
};
const started = [];
const errors = [];

// ---------------------------------------------------------------- the synthetic levels folder

/** A glb of one box (`size` metres): a level a member may or may not have. */
function glbBox(size) {
  const h = size / 2;
  const pos = new Float32Array([-h, 0, -h, h, 0, -h, h, 0, h, -h, 0, h, -h, 2, -h, h, 2, -h, h, 2, h, -h, 2, h]);
  const idx = new Uint16Array([0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 1, 5, 6, 1, 6, 2, 2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0]);
  const bin = Buffer.concat([Buffer.from(pos.buffer), Buffer.from(idx.buffer)]);
  const json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'ground', mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: pos.byteLength },
      { buffer: 0, byteOffset: pos.byteLength, byteLength: idx.byteLength },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 8, type: 'VEC3', min: [-h, 0, -h], max: [h, 2, h] },
      { bufferView: 1, componentType: 5123, count: idx.length, type: 'SCALAR' },
    ],
  };
  let js = Buffer.from(JSON.stringify(json));
  if (js.length % 4) js = Buffer.concat([js, Buffer.alloc(4 - (js.length % 4), 0x20)]);
  const chunk = (len, type) => {
    const b = Buffer.alloc(8);
    b.writeUInt32LE(len, 0);
    b.writeUInt32LE(type, 4);
    return b;
  };
  const head = Buffer.alloc(12);
  head.writeUInt32LE(0x46546c67, 0);
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(12 + 8 + js.length + 8 + bin.length, 8);
  return Buffer.concat([head, chunk(js.length, 0x4e4f534a), js, chunk(bin.length, 0x004e4942), bin]);
}
const LEVELS = join(OUT, 'levels');
const put = (rel, body) => {
  const f = join(LEVELS, rel);
  mkdirSync(join(f, '..'), { recursive: true });
  writeFileSync(f, body);
};
put('synthgame/crossmap/crossmap.glb', glbBox(1600));
put('synthgame/crossmap2/crossmap2.glb', glbBox(900));

// ---------------------------------------------------------------- the app

/** The app, its window driven over WebView2's DevTools port; `args` after the exe. */
async function startApp(label, args = [], cdp = 9440 + Math.floor(Math.random() * 40)) {
  const dir = join(OUT, label);
  mkdirSync(dir, { recursive: true });
  const proc = spawn(EXE, args, {
    env: {
      ...process.env,
      // A window the probe drives may be behind others: drawn and timed as if in front.
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${cdp} --disable-features=CalculateNativeWinOcclusion --disable-renderer-backgrounding --disable-background-timer-throttling`,
      WEBVIEW2_USER_DATA_FOLDER: join(dir, 'webview2'),
      // The app's own session state, Library and levels: none of this PC's.
      APPDATA: join(dir, 'appdata'),
      HEAT3D_DATA_DIR: join(dir, 'data'),
      HEAT3D_LEVELS: LEVELS,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  started.push(() => proc.kill());
  const app = { label, proc, log: '' };
  proc.stdout.on('data', (d) => (app.log += d));
  proc.stderr.on('data', (d) => (app.log += d));
  for (const until = Date.now() + 120_000; !app.browser && Date.now() < until; ) {
    try {
      app.browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
    } catch {
      await sleep(250);
    }
  }
  if (!app.browser) throw new Error(`the app's DevTools port did not open: ${app.log}`);
  started.push(() => app.browser.close().catch(() => {}));
  for (let i = 0; i < 300 && !app.page; i++) {
    app.page = app.browser.contexts().flatMap((c) => c.pages()).find((p) => /^http:\/\/127\.0\.0\.1:\d+\/(\?.*)?$/.test(p.url()));
    if (!app.page) await sleep(100);
  }
  watch(app);
  await app.page.waitForFunction(() => !!window.__heat3dSession?.client?.engine && !!window.__heat3dNative, null, { timeout: 120_000 });
  app.origin = new URL(app.page.url()).origin;
  return app;
}

function watch(v) {
  v.page.on('pageerror', (e) => errors.push(`${v.label}: ${e.message}`));
  v.page.on('console', (m) => {
    if (m.type() === 'error' && !/WebSocket|Failed to load resource|favicon|net::ERR/.test(m.text())) errors.push(`${v.label}: ${m.text().slice(0, 300)}`);
  });
}

// ---------------------------------------------------------------- memory

/**
 * The members' browser (all its processes, private bytes, MB) and the app's (with its WebView2):
 * read every few seconds; past the limit the probe stops everything rather than starve the PC.
 */
const MEM_LIMIT_MB = Number(arg('mem-limit', 5000));
/** All of the probe's browsers and the app together. */
const MEM_TOTAL_MB = Number(arg('mem-total', 8000));
const memPeak = { browser: 0, app: 0 };
let memStep = 'start';
function readMem() {
  const ps = `$all = Get-CimInstance Win32_Process | Select ProcessId, ParentProcessId, Name
$kids = @{}; foreach ($p in $all) { if (-not $kids[[int]$p.ParentProcessId]) { $kids[[int]$p.ParentProcessId] = @() }; $kids[[int]$p.ParentProcessId] += [int]$p.ProcessId }
function Tree($id) { $id; foreach ($k in $kids[$id]) { if ($k -ne $id) { Tree $k } } }
function Sum($ids) { $s = 0; foreach ($i in $ids) { $g = Get-Process -Id $i -ErrorAction SilentlyContinue; if ($g) { $s += $g.PrivateMemorySize64 } }; [int]($s / 1MB) }
$b = @($all | ? { $_.ParentProcessId -eq ${process.pid} -and $_.Name -like 'chrome*' } | % { Tree ([int]$_.ProcessId) })
$a = @($all | ? { $_.ParentProcessId -eq ${process.pid} -and $_.Name -eq '3dheat-app.exe' } | % { Tree ([int]$_.ProcessId) })
function Top($ids) { $t = $ids | % { Get-Process -Id $_ -ErrorAction SilentlyContinue } | Sort-Object PrivateMemorySize64 -Descending | Select -First 1
  if (-not $t) { return '-:0' }
  $c = (Get-CimInstance Win32_Process -Filter "ProcessId=$($t.Id)").CommandLine
  $k = if ($c -match '--type=([a-z-]+)') { $Matches[1] } else { $t.ProcessName }
  "$($k):$([int]($t.PrivateMemorySize64 / 1MB))" }
"$(Sum $b) $(Sum $a) $(Top $b) $(Top $a)"`;
  return new Promise((res) => execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8' }, (e, out) => res(e ? null : out.trim().split(/\s+/).map((x, i) => (i < 2 ? Number(x) : x)))));
}
let memTimer = null;
let memOver = false;
let memLimitOff = false;
function watchMem(onOver) {
  memTimer = setInterval(async () => {
    const m = await readMem();
    if (!m) return;
    memPeak.browser = Math.max(memPeak.browser, m[0]);
    memPeak.app = Math.max(memPeak.app, m[1]);
    if (process.argv.includes('--mem-trace')) console.log(`  mem ${memStep}: browser ${m[0]} MB (largest ${m[2]} MB), app ${m[1]} MB (largest ${m[3]} MB)`);
    if (memOver || memLimitOff) return;
    if (m[0] > MEM_LIMIT_MB || m[1] > MEM_LIMIT_MB || m[0] + m[1] > MEM_TOTAL_MB) {
      memOver = true;
      console.log(`MEMORY over ${MEM_LIMIT_MB} MB at "${memStep}": browser ${m[0]} MB (largest ${m[2]} MB), app ${m[1]} MB (largest ${m[3]} MB) - stopping`);
      onOver();
    }
  }, 4000);
}
async function mem(step) {
  memStep = step;
  const m = await readMem();
  if (m) console.log(`  mem after ${step}: browser ${m[0]} MB, app ${m[1]} MB`);
}

// ---------------------------------------------------------------- the browsers

const chromes = [];
async function browserMember(label, url) {
  // Each member its own browser (its own profile and GPU process): two pages drawing in one
  // headless browser on SwiftShader grow its GPU process by ~100 MB a second, which a hardware
  // GPU's does not (tools/smoke-session-cross.mjs found it; one page per browser stays flat).
  const browser = await chromium.launch({
    headless: !HEADED,
    // The graphics card by default, as members have; `--swiftshader` for a machine without one.
    args: [...(SWIFTSHADER ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--enable-gpu']), '--ignore-gpu-blocklist', '--renderer-process-limit=2', '--num-raster-threads=2'],
  });
  chromes.push(browser);
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 720 }, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  const v = { label, page, ctx };
  watch(v);
  await page.goto(url, { waitUntil: 'commit', timeout: 120_000 });
  await page.waitForFunction(() => !!window.__heat3dSession?.client?.engine, null, { timeout: 300_000 });
  return v;
}

// ---------------------------------------------------------------- in a page (the app's or a browser's)

const S = (v, fn, a) => v.page.evaluate(fn, a);
const ss = (v) => S(v, () => window.__heat3dSession.store.getState());
async function until(v, fn, a, ms = 20_000) {
  try {
    await v.page.waitForFunction(fn, a, { timeout: ms, polling: 200 });
    return true;
  } catch {
    return false;
  }
}
const shot = async (v, name) => {
  if (!SHOTS) return;
  await v.page.screenshot({ path: join(SHOTS, `${caseName}-${name}-${v.label}.png`), timeout: 60_000 }).catch((e) => console.log(`(no screenshot ${name}: ${String(e.message).slice(0, 80)})`));
};
/** A view slice's value (`viewSlices.ts`: mode, heat, filters, timeline, play, ...). */
const slice = (v, key) => S(v, (k) => window.__heat3dSession.client.slices().find((s) => s.key === k)?.capture() ?? null, key);
/** Sets a slice in this viewer, through its stores as a click does; sync sends it from there. */
const setSlice = (v, key, value) => S(v, ([k, val]) => window.__heat3dSession.client.slices().find((s) => s.key === k).apply(val), [key, value]);
const patchSlice = async (v, key, patch) => setSlice(v, key, { ...(await slice(v, key)), ...patch });
const engineDo = (v, fn, a) => S(v, ([src, a]) => new Function('e', 'a', `return (${src})(e, a)`)(window.__heat3dSession.client.engine, a), [fn.toString(), a]);
const pose = (v) => engineDo(v, (e) => e.cameraPose());
const near = (p, q, d = 2) => p && Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z) < d;

/** Drops files on the view, as from the file manager (bytes from this script). */
async function dropFiles(v, paths) {
  const files = paths.map((p) => ({ name: p.split(/[\\/]/).pop(), b64: readFileSync(p).toString('base64') }));
  await S(v, (files) => {
    const dt = new DataTransfer();
    for (const f of files) {
      const bin = atob(f.b64);
      const u = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
      dt.items.add(new File([u], f.name));
    }
    const stage = document.querySelector('.stage');
    stage.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
    stage.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, files);
}
/** Drops data files and presses Load on the card that asks. */
async function loadDrop(v, paths) {
  await dropFiles(v, paths);
  const b = v.page.getByTestId('load-card').getByRole('button', { name: 'Load', exact: true });
  await b.waitFor({ state: 'visible', timeout: 60_000 });
  await b.click();
}
const dataName = (v) => S(v, () => window.__heat3dSession.client.view.stateExtra?.()?.data ?? '');
const openPanel = (v) => S(v, () => window.__heat3dSession.store.getState().setPanel(true));
const closePanel = (v) => S(v, () => window.__heat3dSession.store.getState().setPanel(false));
async function clickText(v, name, opts = {}) {
  const b = v.page.getByRole('button', { name, exact: opts.exact ?? false }).first();
  await b.waitFor({ state: 'visible', timeout: opts.timeout ?? 10_000 });
  await b.click();
}

// ================================================================ Case A: the app hosts

async function joinByLink(label, link, name) {
  const v = await browserMember(label, link);
  await v.page.fill('.session-join input[autocomplete="nickname"]', name).catch(() => {});
  await v.page.locator('.session-join button[type="submit"]').click();
  v.name = name;
  return v;
}

async function caseA() {
  const app = await startApp('appA');
  app.name = 'Hosty';
  await S(app, () => localStorage.setItem('heat3d.session.name', 'Hosty'));
  await app.page.locator('.session-btn').click();
  await clickText(app, 'Host a session from this PC');
  check('the app hosts from its own panel: its window is in the session as the host', await until(app, () => window.__heat3dSession.store.getState().state === 'joined' && window.__heat3dSession.store.getState().role === 'host', null, 40_000), JSON.stringify(await ss(app).then((s) => [s.state, s.role, s.error])) + app.log.slice(-600));
  await shot(app, 'host-in');
  check('the app opens no browser of its own', !/explorer|could not open the browser/.test(app.log));
  // The password and an invite link, from the app's panel.
  await app.page.getByTestId('invite-password').fill(PASSWORD);
  await clickText(app, 'Set', { exact: true });
  check('the password is set from the app', await until(app, () => !!window.__heat3dSession.store.getState().info?.passwordSet));
  await clickText(app, 'Make an invite link');
  check('the app makes an invite link', await until(app, () => /#invite=[0-9a-f]{32,}/.test(document.querySelector('[data-testid="invite-link"] input')?.value ?? '')));
  const link = await app.page.locator('[data-testid="invite-link"] input').inputValue();
  check('the invite link is a network address others can reach', !/127\.0\.0\.1|localhost/.test(new URL(link).hostname) && new URL(link).port === String(APP_PORT), link);
  await shot(app, 'invite');
  await mem('app hosting');
  const m1 = await joinByLink('m1', link, 'Anna');
  check('a browser joins the app\'s session by the invite link at once', await until(m1, () => window.__heat3dSession.store.getState().state === 'joined', null, 30_000), JSON.stringify(await ss(m1).then((s) => [s.state, s.error])));
  await mem('m1 joined');
  // The second: by the password, through the waiting room.
  const m2 = await browserMember('m2', `https://127.0.0.1:${APP_PORT}/#join`);
  await m2.page.fill('.session-join input[autocomplete="nickname"]', 'Ben');
  await m2.page.fill('.session-join input[type="password"]', PASSWORD);
  await m2.page.locator('.session-join button[type="submit"]').click();
  m2.name = 'Ben';
  check('the password join waits in the app host\'s waiting room', await until(app, () => window.__heat3dSession.store.getState().waiting.length === 1, null, 20_000));
  await shot(app, 'waiting');
  await clickText(app, 'Let in', { exact: true });
  check('the app host lets the browser in', await until(m2, () => window.__heat3dSession.store.getState().state === 'joined'));
  const all = [app, m1, m2];
  for (const v of all) v.me = (await ss(v)).me;
  check('the roster has the app and both browsers', await until(app, () => window.__heat3dSession.store.getState().members.filter((m) => m.connected).length === 3));
  await shot(m1, 'joined');
  await mem('m2 joined');
  return { app, m1, m2, all };
}

const hostAsk = (v) => S(v, () => document.querySelector('[data-testid="room-host-ask"]')?.textContent ?? '');
const memberAsk = (v) => S(v, () => document.querySelector('[data-testid="room-member-ask"]')?.textContent ?? '');
const roomStatus = (v) => S(v, () => window.__heat3dSession.room.useMemberRoom.getState().status);
async function okConfirms(v) {
  for (let i = 0; i < 4; i++) {
    await sleep(400);
    const b = v.page.locator('.confirm .dialog-actions button.primary');
    if (await b.isVisible().catch(() => false)) await b.click();
  }
}
/** The levels folder picked in the map section (the app has no local catalogue server), then a map shown. */
async function showMap(v, name) {
  const head = v.page.getByText('Map and background').first();
  const inp = v.page.locator('.section input[webkitdirectory]');
  if (!(await inp.count())) await head.click();
  if (!(await v.page.getByRole('button', { name: 'Show this map' }).count())) await inp.first().setInputFiles(LEVELS);
  await v.page.locator('.section select').filter({ hasText: /Crossmap/ }).first().selectOption({ label: name });
  await clickText(v, 'Show this map');
}

async function caseAData({ app, m1, m2, all }) {
  // ------------------------------------------------ data and the map from the app host, shared
  await loadDrop(app, [join(DEMO, 'tanks.parquet')]);
  check('the app host loads data by a drop', await until(app, () => !!window.__heat3dSession.client.view.stateExtra().data, null, 60_000));
  await showMap(app, 'Crossmap');
  check('the app host shows a map from its levels folder', await until(app, () => window.__heat3dSession.room.useRoom.getState().doc.level !== '', null, 30_000));
  await mem('host data + map');
  check('the browsers are told they lack the map and the data', await until(m1, () => /crossmap/.test(document.querySelector('[data-testid="room-member-missing"]')?.textContent ?? '') && /tanks/.test(document.querySelector('[data-testid="room-member-missing"]')?.textContent ?? '')));
  check('the app host is asked to share, naming both browsers', await until(app, () => /Anna/.test(document.querySelector('[data-testid="room-host-ask"]')?.textContent ?? '') && /Ben/.test(document.querySelector('[data-testid="room-host-ask"]')?.textContent ?? '')), await hostAsk(app));
  const ask = await hostAsk(app);
  check('the question names the map and the data', /crossmap/.test(ask) && /tanks\.parquet/.test(ask), ask);
  await shot(app, 'host-asked');
  // Don't share first: nobody is asked to download.
  await app.page.getByTestId('room-host-decline').click();
  await sleep(2500);
  check('"Don\'t share": the browsers are not offered anything', !(await memberAsk(m1)) && !(await memberAsk(m2)));
  // Then share from the panel by parts: the map only.
  await openPanel(app);
  const shareMap = app.page.getByRole('button', { name: /Share.*crossmap/i }).first();
  const parts = (await shareMap.count()) > 0;
  if (parts) await shareMap.click();
  await okConfirms(app);
  check('the host shares just the map (a part)', parts && (await until(m1, () => /crossmap/.test(document.querySelector('[data-testid="room-member-ask"]')?.textContent ?? ''), null, 20_000)), await memberAsk(m1));
  check('the map alone is offered, not the data', !/tanks/.test(await memberAsk(m1)), await memberAsk(m1));
  await shot(m1, 'member-asked-map');
  await m1.page.getByTestId('room-member-yes').click();
  check('the browser loads the shared map by itself', await until(m1, () => Object.values(window.__heat3dSession.room.useMemberRoom.getState().status).filter((x) => x === 'have').length >= 1, null, 30_000), JSON.stringify(await roomStatus(m1)));
  // Then the rest: Share my data.
  const shareData = app.page.getByRole('button', { name: /Share my data/i }).first();
  if (await shareData.count()) await shareData.click();
  await okConfirms(app);
  for (const v of [m1, m2]) {
    check(`${v.name} is asked to download what it lacks`, await until(v, () => !!document.querySelector('[data-testid="room-member-ask"]'), null, 20_000), await memberAsk(v));
    await v.page.getByTestId('room-member-yes').click();
  }
  for (const v of [m1, m2]) {
    check(`${v.name}: the host's data and map load by themselves`, await until(v, () => {
      const st = window.__heat3dSession.room.useMemberRoom.getState().status;
      const needs = window.__heat3dSession.room.useRoom.getState().doc.needs;
      return needs.length >= 2 && needs.every((n) => st[n.id] === 'have') && !!window.__heat3dSession.client.view.stateExtra().data;
    }, null, 60_000), JSON.stringify(await roomStatus(v)));
  }
  check('the same data everywhere', new Set(await Promise.all(all.map(dataName))).size === 1, JSON.stringify(await Promise.all(all.map(dataName))));
  check('the app host is asked no more', await until(app, () => !document.querySelector('[data-testid="room-host-ask"]'), null, 15_000));
  await shot(m2, 'member-loaded');
  await mem('members loaded data + map');
}

// ---------------------------------------------------------------- shared checks (any host, any members)

/** Waits until every viewer reads the same, up to 12 s (software GL: a frame may take a second). */
async function same(views, label, read) {
  let vals;
  const end = Date.now() + 12_000;
  do {
    vals = await Promise.all(views.map((v) => read(v)));
    if (vals.every((x) => JSON.stringify(x) === JSON.stringify(vals[0]))) break;
    await sleep(400);
  } while (Date.now() < end);
  const ok = check(`${label} reaches everyone`, vals.every((x) => JSON.stringify(x) === JSON.stringify(vals[0])), JSON.stringify(vals));
  if (!ok) for (const v of views) console.log(`  ${v.label}: ${(await S(v, () => window.__heat3dSession.client.view.events.slice(-10))).join(' | ')}`);
  return ok;
}
const pending = (v) => S(v, () => window.__heat3dSession.store.getState().syncPending);
const syncOn = (v, p) => S(v, (p) => window.__heat3dSession.client.setSync(p), p);
const playTime = (v) => S(v, () => window.__heat3dSession.client.slices().find((s) => s.key === 'play').clock.time());
/** Seeks as the timeline does (the store's seek: a new seek count, which the playback clock sends). */
const seek = (v, t) => S(v, (t) => window.__heat3dSession.client.slices().find((x) => x.key === 'play').clock.seek(t), t);

/** Who changes what (`host` the session's host; `a`, `b` two members); the app is one of them. */
async function syncChecks({ host, a, b, all }) {
  // ------------------------------------------------ the host's change is asked about
  await syncOn(a, { on: true, askHost: true });
  await syncOn(b, { on: true, askHost: true });
  await sleep(1500);
  await patchSlice(host, 'heat', { radius: 7.5 });
  const pa = await until(a, () => !!window.__heat3dSession.store.getState().syncPending, null, 10_000);
  check(`${host.label} (host) -> members: the change is asked about, not forced`, pa && (await slice(a, 'heat')).radius !== 7.5, JSON.stringify(await pending(a)));
  await shot(a, 'host-change-prompt');
  await clickText(a, 'Apply too', { exact: true });
  check(`${a.label}: "Apply too" takes it`, await until(a, () => window.__heat3dSession.client.slices().find((s) => s.key === 'heat').capture().radius === 7.5, null, 5000));
  await until(b, () => !!window.__heat3dSession.store.getState().syncPending, null, 10_000);
  await clickText(b, 'Ignore', { exact: true });
  await sleep(600);
  check(`${b.label}: "Ignore" keeps its own`, (await slice(b, 'heat')).radius !== 7.5);
  // ------------------------------------------------ a member's change goes to everyone
  await setSlice(a, 'mode', 'heat-lines');
  await same(all, `${a.label} (member) -> host and others: the mode`, (v) => slice(v, 'mode'));
  check(`${b.label} is told who changed what`, await until(b, () => !!window.__heat3dSession.store.getState().syncApplied, null, 5000));
  await shot(b, 'member-change-note');
  await clickText(b, 'Back to my previous view');
  await sleep(1000);
  check(`${b.label}: "Back to my previous view" for itself only`, (await slice(b, 'mode')) !== 'heat-lines' && (await slice(host, 'mode')) === 'heat-lines', `${await slice(b, 'mode')} / ${await slice(host, 'mode')}`);
  // ------------------------------------------------ Ignore all: out of sync, both ways
  await patchSlice(host, 'heat', { radius: 9 });
  await until(b, () => !!window.__heat3dSession.store.getState().syncPending, null, 10_000);
  await clickText(b, 'Ignore all from now on');
  await sleep(400);
  check(`${b.label}: "Ignore all from now on" turns its sync off`, !(await ss(b)).sync.on);
  await setSlice(host, 'mode', 'heat-teams');
  await patchSlice(b, 'heat', { radius: 3.25 });
  await sleep(2000);
  check(`${b.label} out of sync: the host's changes stay away, its own reach nobody`, (await slice(b, 'mode')) !== 'heat-teams' && (await slice(host, 'heat')).radius !== 3.25 && (await slice(a, 'heat')).radius !== 3.25);
  await syncOn(b, { on: true, askHost: false });
  await syncOn(a, { askHost: false });
  check(`${b.label}: sync on again takes the session's view`, await until(b, () => window.__heat3dSession.client.slices().find((s) => s.key === 'mode').capture() === 'heat-teams', null, 8000), await slice(b, 'mode'));
  // ------------------------------------------------ every mode, tab, setting and filter
  for (const [who, mode] of [[a, 'heat-simple'], [host, 'heat-difference'], [b, 'heat-teams'], [a, 'heat-lines'], [host, 'team'], [b, 'heat-simple']]) {
    await setSlice(who, 'mode', mode);
    await same(all, `mode ${mode} from ${who.label}`, (v) => slice(v, 'mode'));
  }
  await patchSlice(b, 'heat', { radius: 4.5, falloff: 2.2 });
  await same(all, `heat settings from ${b.label}`, (v) => slice(v, 'heat').then((h) => [h.radius, h.falloff]));
  const f = await slice(host, 'filters');
  await setSlice(a, 'filters', { ...f, positive: f.negative, negative: f.positive });
  await same(all, `difference sides (filters) from ${a.label}`, (v) => slice(v, 'filters').then((x) => [x.positive, x.negative]));
  await setSlice(host, 'filters', { ...f, hidden: [f.positive[0]].filter(Boolean) });
  await same(all, `a team hidden from ${host.label}`, (v) => slice(v, 'filters').then((x) => x.hidden));
  await setSlice(host, 'filters', f);
  await patchSlice(a, 'figures', { figureScale: 2 });
  await same(all, `figure settings from ${a.label}`, (v) => slice(v, 'figures').then((x) => x.figureScale));
  for (const [who, tab] of [[b, 'match'], [host, 'plan'], [a, 'vehicle'], [b, 'race'], [host, 'heat']]) {
    await setSlice(who, 'tab', tab);
    await same(all, `workspace ${tab} from ${who.label}`, (v) => slice(v, 'tab'));
  }
  // The host's sync off: its changes stay with it.
  await syncOn(host, { on: false });
  await patchSlice(host, 'heat', { radius: 12 });
  await sleep(2000);
  check(`${host.label} (host) out of sync: its change stays with it`, (await slice(a, 'heat')).radius !== 12 && (await slice(b, 'heat')).radius !== 12);
  await syncOn(host, { on: true });
  await sleep(2500);
}

async function playbackChecks({ host, a, b, all }) {
  await setSlice(a, 'mode', 'heat-simple');
  await setSlice(a, 'timeline', { ...(await slice(a, 'timeline')), mode: 'play' });
  await sleep(1000);
  await seek(a, 20);
  await setSlice(a, 'play', { playing: true, speed: 4, reverse: false, n: 1 });
  await sleep(3000);
  const ph = () => Promise.all(all.map(async (v) => [await playTime(v), (await slice(v, 'play')).playing, (await slice(v, 'play')).speed]));
  const spread = (t) => Math.max(...t.map((x) => x[0])) - Math.min(...t.map((x) => x[0]));
  let t = await ph();
  check(`play from ${a.label} reaches everyone with its speed`, t.every((x) => x[1] && x[2] === 4), JSON.stringify(t));
  check('playing, everyone is at the same moment (within 1.2 s of data at speed 4)', spread(t) < 1.2, t.map((x) => x[0].toFixed(2)).join(' '));
  await seek(host, 5);
  await setSlice(host, 'play', { ...(await slice(host, 'play')), speed: 2 });
  await sleep(1500);
  t = await ph();
  check(`a seek and speed while playing from ${host.label} reach everyone`, spread(t) < 1.2 && t.every((x) => x[0] < 20 && x[2] === 2), JSON.stringify(t));
  await setSlice(b, 'play', { ...(await slice(b, 'play')), playing: false });
  await sleep(1500);
  t = await ph();
  check(`pause from ${b.label} reaches everyone, at the same moment`, t.every((x) => !x[1]) && spread(t) < 0.6, JSON.stringify(t));
  await seek(host, 12.5);
  await sleep(1500);
  t = await ph();
  check(`a seek while paused from ${host.label} reaches everyone`, t.every((x) => Math.abs(x[0] - 12.5) < 0.1), JSON.stringify(t));
  await setSlice(host, 'mode', 'heat-simple');
  await setSlice(host, 'timeline', { ...(await slice(host, 'timeline')), mode: 'all' });
  await sleep(1500);
}

const pins = (v) => S(v, () => window.__heat3dSession.marks.getState().doc.pins.map((p) => p.text).sort().join(','));
async function markChecks({ host, a, b, all }) {
  for (const v of all) for (const k of [1, 2]) await S(v, (txt) => window.__heat3dSession.marks.getState().addPin({ x: Math.random() * 50, y: 0, z: 2 }, txt, txt, window.__heat3dSession.browserKey()), `${v.label}-${k}`);
  const want = all.flatMap((v) => [`${v.label}-1`, `${v.label}-2`]).sort().join(',');
  await same(all, "everyone's marks", pins);
  check("everyone sees everyone's marks", (await pins(host)) === want, await pins(host));
  await openPanel(a);
  await clickText(a, 'Erase mine');
  const left = all.filter((v) => v !== a).flatMap((v) => [`${v.label}-1`, `${v.label}-2`]).sort().join(',');
  await sleep(1500);
  check(`"Erase mine" from ${a.label} reaches everyone`, (await Promise.all(all.map(pins))).every((x) => x === left), (await Promise.all(all.map(pins))).join(' | '));
  await openPanel(host);
  await clickText(host, 'Erase all');
  await host.page.getByRole('button', { name: 'Erase all' }).last().click().catch(() => undefined);
  await sleep(1500);
  check(`"Erase all" from ${host.label} clears everyone's, for everyone`, (await Promise.all(all.map(pins))).every((x) => x === ''));
  await sleep(3000);
  check('erased marks do not come back', (await Promise.all(all.map(pins))).every((x) => x === ''));
  // A drawing (a line in the world) both ways.
  await S(a, () => window.__heat3dSession.marks.getState().addStroke([{ x: 0, y: 1, z: 0 }, { x: 30, y: 1, z: 30 }], 'line', window.__heat3dSession.browserKey()));
  const strokes = (v) => S(v, () => window.__heat3dSession.marks.getState().doc.strokes?.length ?? -1);
  await same(all, `a drawing from ${a.label}`, strokes);
  for (const v of all) await closePanel(v);
}

async function pointerChecks({ host, a, all }) {
  for (const [from, to] of [[a, host], [host, a]]) {
    await engineDo(from, (e) => e.frameDataset?.(true));
    await sleep(1500);
    const box = await S(from, () => {
      const r = window.__heat3dSession.client.engine.canvas.getBoundingClientRect();
      return { x: r.left, y: r.top, width: r.width, height: r.height };
    });
    for (let i = 0; i < 6; i++) {
      await from.page.mouse.move(box.x + box.width * (0.5 + i * 0.01), box.y + box.height * 0.5);
      await sleep(150);
    }
    const ok = await until(to, (id) => {
      const c = window.__heat3dSession.presence.get(id)?.cursor;
      return !!c && [c.x, c.y, c.z].every(Number.isFinite);
    }, from.me, 8000);
    const cur = await S(to, (id) => window.__heat3dSession.presence.get(id)?.cursor ?? null, from.me);
    check(`the 3D pointer of ${from.label} reaches ${to.label} as a point in the world`, ok, JSON.stringify(cur));
    await shot(to, `pointer-from-${from.label}`);
  }
}

const reg = (v, key, fn, arg) => S(v, ([key, src, arg]) => new Function('d', 'arg', `return (${src})(d, arg)`)(window.__heat3dSession.client.sync.reg.get(key), arg), [key, fn.toString(), arg]);
async function notesChecks({ host, a, b, all }) {
  // Editing someone else's analysis takes the elevated role (a draw-only member edits its own).
  for (const v of [a, b]) await S(host, (id) => window.__heat3dSession.client.admin('setRole', id, { role: 'elevated' }), v.me);
  for (const v of [a, b]) await until(v, () => window.__heat3dSession.store.getState().role === 'elevated', null, 8000);
  const now = Date.now();
  const docId = `a${now}`;
  await reg(host, 'notes', (d, [id, now]) => {
    const book = d.get();
    d.set({ ...book, docs: [...book.docs, { id, title: 'Plan', body: 'Alpha.\n\nBravo.\n\nCharlie.', blocks: {}, author: 'host', created: now, updated: now }] });
  }, [docId, now]);
  const body = (v) => reg(v, 'notes', (d, id) => d.get().docs.find((x) => x.id === id)?.body ?? null, docId);
  await same(all, `an analysis written in ${host.label}`, body);
  // Three type at once in different places.
  const edit = (v, text) => reg(v, 'notes', (d, [id, text]) => {
    const book = d.get();
    d.set({ ...book, docs: book.docs.map((x) => (x.id === id ? { ...x, body: text, updated: Date.now() } : x)) });
  }, [docId, text]);
  await Promise.all([edit(a, 'Alpha one.\n\nBravo.\n\nCharlie.'), edit(b, 'Alpha.\n\nBravo.\n\nCharlie two.'), edit(host, 'Alpha.\n\nBravo three.\n\nCharlie.')]);
  await same(all, 'three typing at once: the same text', body);
  const merged = await body(host);
  check("three typing at once: no one's words lost", ['one', 'two', 'three'].every((w) => merged?.includes(w)), JSON.stringify(merged));
  // A private note stays with its writer; shared, it reaches everyone.
  const noteId = `n${now}`;
  await reg(b, 'notes', (d, [id, now]) => {
    const book = d.get();
    d.set({ ...book, notes: [...book.notes, { id, title: 'mine', text: 'secret', tags: [], color: '#fc0', anchor: { kind: 'match', id: 'demo' }, private: true, author: 'b', created: now, updated: now }] });
  }, [noteId, now]);
  await sleep(2000);
  const has = (v) => reg(v, 'notes', (d, id) => d.get().notes.some((n) => n.id === id), noteId);
  check(`a private note of ${b.label} stays with it`, (await has(b)) && !(await has(host)) && !(await has(a)));
  await reg(b, 'notes', (d, id) => {
    const book = d.get();
    d.set({ ...book, notes: book.notes.map((n) => (n.id === id ? { ...n, private: undefined, updated: Date.now() } : n)) });
  }, noteId);
  await same(all, `the note shared by ${b.label}`, has);
  check('the shared note is there', await has(host));
}

async function dashboardChecks({ host, a, b, all }) {
  const now = Date.now();
  const add = (v, d) =>
    reg(v, 'dashboards', (doc, d) => {
      const s = doc.get();
      doc.set({ dashboards: [...s.dashboards, d.dash], pages: [...s.pages, d.page], tiles: [...s.tiles, ...d.tiles] });
    }, d);
  const one = (id, name, priv, kind) => ({
    dash: { id, name, theme: 'auto', link: { followView: true, driveView: false, volume: false }, ...(priv ? { private: true } : {}), at: now },
    page: { id: `${id}p`, dashId: id, name: 'Page 1', order: 0 },
    tiles: [{ id: `${id}t1`, pageId: `${id}p`, kind, x: 0, y: 0, w: 6, h: 4, values: [] }],
  });
  await add(host, one(`dh${now}`, 'Shared board', false, 'bar'));
  await add(a, one(`da${now}`, 'My own board', true, 'kpi'));
  const view = (v) => reg(v, 'dashboards', (doc) => {
    const s = doc.get();
    return s.dashboards.map((d) => `${d.name}:${s.pages.filter((p) => p.dashId === d.id).length}:${s.tiles.filter((t) => s.pages.some((p) => p.dashId === d.id && p.id === t.pageId)).length}`).sort().join(',');
  });
  await same([host, b], `a shared dashboard (page and chart) from ${host.label}`, view);
  check(`${b.label} has the shared dashboard with its page and chart`, /Shared board:1:1/.test(await view(b)), await view(b));
  check(`a private dashboard of ${a.label} stays with it`, /My own board/.test(await view(a)) && !/My own board/.test(await view(host)) && !/My own board/.test(await view(b)), `${await view(a)} | ${await view(host)}`);
  // Two add charts to the shared one at once.
  await Promise.all([
    reg(a, 'dashboards', (doc, id) => { const s = doc.get(); doc.set({ ...s, tiles: [...s.tiles, { id: `${id}ta`, pageId: `${id}p`, kind: 'line', x: 0, y: 4, w: 6, h: 4, values: [] }] }); }, `dh${now}`),
    reg(b, 'dashboards', (doc, id) => { const s = doc.get(); doc.set({ ...s, tiles: [...s.tiles, { id: `${id}tb`, pageId: `${id}p`, kind: 'pie', x: 6, y: 4, w: 6, h: 4, values: [] }] }); }, `dh${now}`),
  ]);
  const shared = (v) => reg(v, 'dashboards', (doc, id) => doc.get().tiles.filter((t) => t.pageId === `${id}p`).map((t) => t.kind).sort().join(','), `dh${now}`);
  await same(all, 'charts added at once to the shared dashboard', shared);
  check('both charts are kept', (await shared(host)) === 'bar,line,pie', await shared(host));
}

async function followChecks({ host, a, b, all }) {
  const near = (p, q, d = 2) => p && Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z) < d;
  for (const v of all) await syncOn(v, { camera: false });
  await S(host, () => window.__heat3dSession.client.setFollow('follow', 0));
  check(`"follow me" from ${host.label} is asked, not forced`, await until(a, () => window.__heat3dSession.store.getState().followAsk !== null, null, 8000));
  await shot(a, 'follow-request');
  await clickText(a, 'Follow', { exact: true });
  await until(b, () => window.__heat3dSession.store.getState().followAsk !== null, null, 8000);
  await clickText(b, 'No thanks');
  await engineDo(host, (e) => e.setCameraPose({ x: 123, y: 45, z: -67 }, { x: 0, y: -0.3, z: -1 }));
  await sleep(2500);
  check(`${a.label} said yes and follows ${host.label}'s camera`, near((await pose(a)).position, { x: 123, y: 45, z: -67 }), JSON.stringify((await pose(a)).position));
  check(`${b.label} said no and keeps its own`, !near((await pose(b)).position, { x: 123, y: 45, z: -67 }, 5));
  await engineDo(a, (e) => e.setCameraPose(null, { x: 1, y: 0, z: 0 }));
  await engineDo(host, (e) => e.setCameraPose({ x: 130, y: 45, z: -60 }, { x: 0, y: -0.3, z: -1 }));
  await sleep(2500);
  const fa = await pose(a);
  check(`following, ${a.label} looks around freely from the host's place`, Math.hypot(fa.position.x - 130, fa.position.z + 60) < 2 && fa.forward.x > 0.9, JSON.stringify(fa));
  await a.page.locator('.session-follow-bar .icon-btn').click();
  await sleep(300);
  await engineDo(host, (e) => e.setCameraPose({ x: 300, y: 45, z: 300 }, null));
  await S(host, () => window.__heat3dSession.client.setFollow('follow', 0));
  await sleep(2000);
  check('the X stops following, and it does not start again', (await ss(a)).followPeer === null && !near((await pose(a)).position, { x: 300, y: 45, z: 300 }, 5) && (await ss(a)).followAsk === null);
  await S(b, (id) => window.__heat3dSession.client.followMember(id), host.me);
  await sleep(500);
  await openPanel(host);
  await clickText(host, 'Let everyone go');
  await sleep(1000);
  check(`${host.label} lets everyone go`, (await ss(b)).followPeer === null);
  // The other way: the host follows a member by the member row's Follow.
  await engineDo(a, (e) => e.setCameraPose({ x: -55, y: 70, z: 44 }, { x: 0, y: -1, z: 0.01 }));
  await S(host, (id) => window.__heat3dSession.client.followMember(id), a.me);
  await sleep(2500);
  check(`${host.label} follows ${a.label}'s camera`, near((await pose(host)).position, { x: -55, y: 70, z: 44 }), JSON.stringify((await pose(host)).position));
  await S(host, () => window.__heat3dSession.client.followMember(null));
  // Look here, both ways: a request card.
  await S(a, (to) => window.__heat3dSession.client.lookHere({ note: 'here', to: [to] }), host.me);
  check(`"look where I look" from ${a.label} arrives at ${host.label} as a request`, await until(host, () => window.__heat3dSession.store.getState().looks.length > 0, null, 8000));
  await engineDo(host, (e) => e.setCameraPose({ x: 10, y: 99, z: 10 }, { x: 0, y: -1, z: 0.01 }));
  await S(host, (to) => window.__heat3dSession.client.lookHere({ note: 'there', to: [to] }), b.me);
  check(`"look where I look" from ${host.label} arrives at ${b.label}`, await until(b, () => window.__heat3dSession.store.getState().looks.length > 0, null, 8000));
  await openPanel(b);
  await clickText(b, 'Look', { exact: true });
  await sleep(2000);
  check(`${b.label} takes the look: its camera goes there`, near((await pose(b)).position, { x: 10, y: 99, z: 10 }, 5), JSON.stringify((await pose(b)).position));
  // The eye: another member's view for a while, and back.
  await syncOn(a, { on: false });
  await setSlice(a, 'mode', 'heat-teams');
  await patchSlice(a, 'heat', { radius: 11 });
  await syncOn(host, { on: false });
  await setSlice(host, 'mode', 'heat-simple');
  await engineDo(a, (e) => e.setCameraPose({ x: -40, y: 80, z: 40 }, { x: 0, y: -1, z: 0.01 }));
  await sleep(800);
  const before = await pose(host);
  await openPanel(host);
  await clickText(host, `See what ${a.name} sees`);
  await sleep(2500);
  check(`the eye: ${host.label} sees ${a.label}'s mode and settings`, (await slice(host, 'mode')) === 'heat-teams' && (await slice(host, 'heat')).radius === 11);
  check(`the eye: ${host.label} sees ${a.label}'s camera`, near((await pose(host)).position, { x: -40, y: 80, z: 40 }), JSON.stringify((await pose(host)).position));
  await shot(host, 'peek');
  await setSlice(a, 'mode', 'heat-lines');
  check('while looking, their changes come too', await until(host, () => window.__heat3dSession.client.slices().find((s) => s.key === 'mode').capture() === 'heat-lines', null, 6000));
  await host.page.locator('.session-peek-bar button').click();
  await sleep(1500);
  const after = await pose(host);
  check('"Back to my view" brings its own view and camera back', (await slice(host, 'mode')) === 'heat-simple' && Math.hypot(after.position.x - before.position.x, after.position.z - before.position.z) < 1, `${await slice(host, 'mode')} ${JSON.stringify(after.position)}`);
  for (const v of all) await syncOn(v, { on: true });
  for (const v of all) await closePanel(v);
  await sleep(2000);
}

async function roleChecks({ host, a, b }) {
  // The host gives b the elevated role from its member row; a member cannot raise itself.
  await S(host, (id) => window.__heat3dSession.client.admin('setRole', id, { role: 'elevated' }), b.me);
  check(`${host.label} gives ${b.label} a role`, await until(b, () => window.__heat3dSession.store.getState().role === 'elevated', null, 8000), (await ss(b)).role);
  await S(a, (id) => window.__heat3dSession.client.admin('setRole', id, { role: 'admin' }), a.me);
  await sleep(1500);
  check(`${a.label} cannot raise its own role`, (await ss(a)).role !== 'admin', (await ss(a)).role);
}

async function reconnectChecks({ host, a, all }) {
  const me = a.me;
  await S(a, () => window.__heat3dSession.client.ws.close());
  await sleep(100);
  await S(a, () => window.__heat3dSession.marks.getState().addPin({ x: 1, y: 0, z: 1 }, 'while-away', 'while-away', window.__heat3dSession.browserKey()));
  const back = await until(a, (me) => window.__heat3dSession.store.getState().state === 'joined' && window.__heat3dSession.store.getState().me === me, me, 20_000);
  check(`${a.label} drops and comes back as the same member`, back, JSON.stringify(await ss(a).then((s) => [s.state, s.me, me])));
  check('an edit made while away arrives after the reconnect', await until(host, () => window.__heat3dSession.marks.getState().doc.pins.some((p) => p.text === 'while-away'), null, 10_000));
  // A whole page reload (a member closes the tab and comes back by the same link).
  const before = (await ss(host)).members.filter((m) => m.connected).length;
  await a.page.reload({ waitUntil: 'commit' });
  await a.page.waitForFunction(() => !!window.__heat3dSession?.client?.engine, null, { timeout: 120_000 });
  const rejoined = await until(a, () => window.__heat3dSession.store.getState().state === 'joined', null, 30_000);
  check(`${a.label} reloads and is back in the session by itself`, rejoined, JSON.stringify(await ss(a).then((s) => [s.state, s.error])));
  check('the roster is whole again', await until(host, (n) => window.__heat3dSession.store.getState().members.filter((m) => m.connected).length === n, before, 15_000));
  // A reloaded page asks before it takes the host's changes again (the setting's default).
  await syncOn(a, { on: true, askHost: false });
  // Its data went with the page: it is offered the host's again, and loads it by itself.
  check(`${a.label} is offered the host's data again after the reload`, await until(a, () => !!document.querySelector('[data-testid="room-member-ask"]'), null, 30_000), await memberAsk(a));
  await a.page.getByTestId('room-member-yes').click().catch(() => undefined);
  check(`${a.label} has the data and the map again`, await until(a, () => {
    const st = window.__heat3dSession.room.useMemberRoom.getState().status;
    const needs = window.__heat3dSession.room.useRoom.getState().doc.needs;
    return needs.length >= 2 && needs.every((n) => st[n.id] === 'have') && !!window.__heat3dSession.client.view.stateExtra().data;
  }, null, 60_000), JSON.stringify(await roomStatus(a)));
  await S(host, () => window.__heat3dSession.marks.getState().removeWhere(() => true));
}

/** The checks of a running session, in order; `--only a,b` runs some of them. */
const SECTIONS = [
  ['roles', roleChecks],
  ['sync', syncChecks],
  ['playback', playbackChecks],
  ['marks', markChecks],
  ['pointer', pointerChecks],
  ['notes', notesChecks],
  ['dashboards', dashboardChecks],
  ['follow', followChecks],
  ['reconnect', reconnectChecks],
];
/** How long the host's page is busy around a switch to the tactics board (`--only plantiming`). */
async function planTiming({ host }) {
  for (const tab of ['match', 'plan', 'heat', 'plan']) {
    await S(host, () => {
      window.__gaps = [];
      let last = performance.now();
      clearInterval(window.__gi);
      window.__gi = setInterval(() => {
        const n = performance.now();
        if (n - last > 120) window.__gaps.push(Math.round(n - last));
        last = n;
      }, 20);
    });
    const t0 = Date.now();
    await setSlice(host, 'tab', tab);
    await until(host, (tab) => window.__heat3dSession.client.view.events.some((e) => e.includes(`send tab`)) && window.__heat3dSession.client.slices().find((s) => s.key === 'tab').capture() === tab, tab, 20_000);
    await sleep(3000);
    const r = await S(host, () => ({ gaps: window.__gaps.slice(0, 12), ev: window.__heat3dSession.client.view.events.slice(-6) }));
    console.log(`  ${tab}: ${Date.now() - t0} ms; main-thread gaps ${JSON.stringify(r.gaps)}; ${r.ev.join(' | ')}`);
  }
}

/** The app's memory while it plays in team mode, with DevTools attached and then not (`--only appleak`). */
async function appLeak({ host }) {
  await setSlice(host, 'mode', 'team');
  await setSlice(host, 'timeline', { ...(await slice(host, 'timeline')), mode: 'play' });
  await seek(host, 20);
  await setSlice(host, 'play', { playing: true, speed: 4, reverse: false, n: 1 });
  for (let i = 0; i < 6; i++) {
    await sleep(5000);
    console.log(`  attached ${(i + 1) * 5}s: ${JSON.stringify(await readMem())}`);
  }
  memLimitOff = true;
  await host.browser.close().catch(() => undefined);
  for (let i = 0; i < 12; i++) {
    await sleep(5000);
    const m = await readMem();
    console.log(`  detached ${(i + 1) * 5}s: ${JSON.stringify(m)}`);
    if (m && m[1] > MEM_LIMIT_MB) break;
  }
}

async function sections(roles) {
  const only = arg('only', '');
  if (only === 'plantiming') return planTiming(roles);
  if (only === 'appleak') return appLeak(roles);
  for (const [name, run] of SECTIONS) {
    if (only && !only.split(',').includes(name)) continue;
    memStep = name;
    await run(roles);
    await mem(name);
  }
}

async function caseARest({ app, m1, m2, all }) {
  app.app = true;
  const roles = { host: app, a: m1, b: m2, all };
  await sections(roles);
  // The app host's own: video for a member, Paint and Cloud on its native viewport.
  for (const [name, run] of [['video', videoChecks], ['heatmodes', heatModeChecks]]) {
    const only = arg('only', '');
    if (only && !only.split(',').includes(name)) continue;
    memStep = name;
    await run(roles);
    await mem(name);
  }
}

// ---------------------------------------------------------------- video, heat as Paint / Cloud (the app hosts)

async function videoChecks({ host, b }) {
  // A member asks for its view as video, drawn by the app host's native viewport.
  await openPanel(b);
  const startBtn = b.page.getByRole('button', { name: 'Watch as video' });
  const can = await startBtn.isEnabled({ timeout: 10_000 }).catch(() => false);
  const why = await S(b, async () => {
    const r = await fetch(`${location.origin}/__heat3d/video/info`, { method: 'POST', headers: { Authorization: `Bearer ${window.__heat3dSession.client.token()}` }, body: '' });
    return `${r.status} ${(await r.text()).slice(0, 300)}`;
  }).catch((e) => String(e));
  const backend = await engineDo(host, (e) => e.live?.backend);
  check(`${b.label} may ask the app host for its view as video`, can, `info ${why}; the app draws with ${backend}`);
  if (!can) return;
  await startBtn.click();
  const playing = await until(b, () => {
    const v = [...document.querySelectorAll('video')].find((x) => x.videoWidth > 0);
    return !!v && v.currentTime > 0.5;
  }, null, 40_000);
  const info = await S(b, () => [...document.querySelectorAll('video')].map((v) => ({ w: v.videoWidth, h: v.videoHeight, t: v.currentTime, paused: v.paused })));
  check(`${b.label} gets the video from the app (frames arrive)`, playing, JSON.stringify(info) + ' ' + (await b.page.locator('.session-panel').innerText().catch(() => '')).slice(-300));
  await shot(b, 'video');
  if (playing) {
    const t0 = await S(b, () => [...document.querySelectorAll('video')].find((x) => x.videoWidth > 0).currentTime);
    // Its camera moves the app's drawing of it.
    await engineDo(b, (e) => e.setCameraPose({ x: 200, y: 300, z: 200 }, { x: -0.5, y: -0.7, z: -0.5 }));
    await sleep(3000);
    const t1 = await S(b, () => [...document.querySelectorAll('video')].find((x) => x.videoWidth > 0).currentTime);
    check('the video keeps playing while the member moves its camera', t1 > t0 + 1, `${t0} -> ${t1}`);
  }
  await clickText(b, 'Stop the video').catch(() => undefined);
  await sleep(1000);
  check('the video stops', await until(b, () => ![...document.querySelectorAll('video')].some((v) => v.videoWidth > 0 && !v.paused), null, 10_000));
  await closePanel(b);
}

/** The share of lit pixels in a viewer's picture, and its picture's mean colour (members: the engine's capture). */
const picture = (v) =>
  S(v, async () => {
    const c = await window.__heat3dSession.client.engine.captureFrame?.();
    if (!c) return null;
    let lit = 0;
    let r = 0;
    for (let i = 0; i < c.width * c.height; i++) {
      const s = c.rgba[i * 4] + c.rgba[i * 4 + 1] + c.rgba[i * 4 + 2];
      if (s > 90) lit++;
      r += c.rgba[i * 4];
    }
    return { lit: lit / (c.width * c.height), r: r / (c.width * c.height), w: c.width };
  });

async function heatModeChecks({ host, a, b, all }) {
  await setSlice(host, 'tab', 'heat');
  await setSlice(host, 'mode', 'heat-simple');
  await setSlice(host, 'timeline', { ...(await slice(host, 'timeline')), mode: 'all' });
  // Everyone from the same place.
  await engineDo(host, (e) => e.frameDataset?.(true));
  await sleep(1500);
  const p = await pose(host);
  for (const v of [a, b]) await engineDo(v, (e, p) => e.setCameraPose(p.position, p.forward), p);
  for (const display of ['sprites', 'paint', 'cloud']) {
    await patchSlice(host, 'heat', { display });
    await same(all, `heat shown as ${display} from ${host.label}`, (v) => slice(v, 'heat').then((h) => h.display));
    await sleep(3500);
    const pics = await Promise.all([a, b].map(picture));
    check(`members draw the ${display} heat (lit picture)`, pics.every((x) => x && x.lit > 0.002), JSON.stringify(pics));
    check(`both members see the same ${display} heat (same share lit, same mean red)`, pics.every((x) => x) && Math.abs(pics[0].lit - pics[1].lit) < 0.05 && Math.abs(pics[0].r - pics[1].r) < 8, JSON.stringify(pics));
    await shot(a, `heat-${display}`);
  }
  await patchSlice(host, 'heat', { display: 'sprites' });
}

// ================================================================ Case B: 3dheat serve hosts, the app joins

async function caseB() {
  const port = 7700 + Math.floor(Math.random() * 90);
  const state = join(OUT, 'serveB');
  mkdirSync(state, { recursive: true });
  const srv = spawn(SERVE, ['serve', '--port', String(port), '--name', 'Cross B', '--password-env', 'HEAT3D_CROSS_PW', '--state-dir', state, '--catalog', LEVELS, '--max-per-addr', '16', '--no-update-check'], {
    env: { ...process.env, HEAT3D_CROSS_PW: PASSWORD },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  started.push(() => srv.kill());
  let srvLog = '';
  srv.stdout.on('data', (d) => (srvLog += d));
  srv.stderr.on('data', (d) => (srvLog += d));
  for (let i = 0; i < 100 && !/Certificate SHA-256/.test(srvLog); i++) await sleep(200);
  const fp = srvLog.match(/Certificate SHA-256: ([0-9A-F:]+)/)?.[1] ?? '';
  const lan = srvLog.match(/Join: (https:\/\/\d+\.\d+\.\d+\.\d+:\d+)\/#join/)?.[1] ?? `https://127.0.0.1:${port}`;
  check('3dheat serve runs (TLS, password)', !!fp, srvLog.slice(-400));
  // The host: a browser on the server's own page, "Host this session".
  const host = await browserMember('hostB', `https://127.0.0.1:${port}/`);
  host.name = 'Hanna';
  await openPanel(host);
  await host.page.fill('.session-join input[autocomplete="nickname"]', 'Hanna');
  await host.page.getByTestId('session-host-here').click();
  check('the browser host is in as the host', await until(host, () => window.__heat3dSession.store.getState().role === 'host', null, 20_000));
  // A browser member by password.
  const m = await browserMember('mB', `https://127.0.0.1:${port}/#join`);
  m.name = 'Mia';
  await m.page.fill('.session-join input[autocomplete="nickname"]', 'Mia');
  await m.page.fill('.session-join input[type="password"]', PASSWORD);
  await m.page.locator('.session-join button[type="submit"]').click();
  await until(host, () => window.__heat3dSession.store.getState().waiting.length === 1, null, 20_000);
  await openPanel(host);
  await clickText(host, 'Let in', { exact: true });
  check('the browser member is in', await until(m, () => window.__heat3dSession.store.getState().state === 'joined', null, 20_000));
  // The app joins as a member, from its session panel: the network address, a name, the password.
  const app = await startApp('appB');
  app.name = 'Appy';
  app.app = true;
  await app.page.locator('.session-btn').click();
  await app.page.locator('.session-join input').first().fill(lan);
  await app.page.fill('.session-join input[autocomplete="nickname"]', 'Appy');
  await app.page.fill('.session-join input[type="password"]', PASSWORD);
  await app.page.locator('.session-join button[type="submit"]').click();
  check("the app knocks on the server's waiting room from its panel", await until(host, () => window.__heat3dSession.store.getState().waiting.length === 1, null, 30_000), JSON.stringify(await ss(app).then((s) => [s.state, s.error])) + app.log.slice(-300));
  await shot(app, 'knocking');
  await clickText(host, 'Let in', { exact: true });
  await S(host, () => window.__heat3dSession.store.getState().waiting.length);
  check('the host lets the app in', await until(app, () => window.__heat3dSession.store.getState().state === 'joined', null, 20_000), JSON.stringify(await ss(app).then((s) => [s.state, s.error])));
  const shown = await app.page.getByTestId('bridge-fingerprint').textContent({ timeout: 5000 }).catch(() => '');
  check("the app shows the server's certificate, the same as the server's", !!fp && shown.includes(fp), `${shown} vs ${fp}`);
  const cardFp = await host.page.getByTestId('server-fingerprint').textContent({ timeout: 5000 }).catch(() => '');
  check("the host's panel shows the certificate to compare", !!fp && cardFp.includes(fp), cardFp);
  const all = [host, m, app];
  for (const v of all) v.me = (await ss(v)).me;
  // Let in by password as a viewer; the host gives the app drawing rights.
  await S(host, (id) => window.__heat3dSession.client.admin('setRole', id, { role: 'draw' }), app.me);
  check('the host gives the app a role', await until(app, () => window.__heat3dSession.store.getState().role === 'draw', null, 8000));
  check('the roster has the browser host, the browser and the app', await until(host, () => window.__heat3dSession.store.getState().members.filter((x) => x.connected).length === 3));
  await shot(app, 'joined');
  await mem('B joined');
  // ------------------------------------------------ data and map from the browser host, shared to the app
  await loadDrop(host, [join(DEMO, 'tanks.parquet')]);
  check('the browser host loads data', await until(host, () => !!window.__heat3dSession.client.view.stateExtra().data, null, 60_000));
  await showMap(host, 'Crossmap');
  check('the browser host shows a map from its levels folder', await until(host, () => window.__heat3dSession.room.useRoom.getState().doc.level !== '', null, 30_000));
  check('the app is told it lacks the map and the data', await until(app, () => !!document.querySelector('[data-testid="room-member-missing"]'), null, 30_000));
  check('the browser host is asked to share the map and the data, naming the app', await until(host, () => /Appy/.test(document.querySelector('[data-testid="room-host-ask"]')?.textContent ?? '') && /crossmap/.test(document.querySelector('[data-testid="room-host-ask"]')?.textContent ?? '') && /tanks/.test(document.querySelector('[data-testid="room-host-ask"]')?.textContent ?? ''), null, 20_000), await hostAsk(host));
  await host.page.getByTestId('room-host-share').click();
  await okConfirms(host);
  for (const v of [app, m]) {
    check(`${v.name} is asked to download`, await until(v, () => !!document.querySelector('[data-testid="room-member-ask"]'), null, 20_000), await memberAsk(v));
    await v.page.getByTestId('room-member-yes').click();
  }
  for (const v of [app, m]) {
    check(`${v.name}: the host's data and map load by themselves${v === app ? ' (through the app\'s bridge)' : ''}`, await until(v, () => {
      const st = window.__heat3dSession.room.useMemberRoom.getState().status;
      const needs = window.__heat3dSession.room.useRoom.getState().doc.needs;
      return needs.length >= 2 && needs.every((n) => st[n.id] === 'have') && !!window.__heat3dSession.client.view.stateExtra().data;
    }, null, 90_000), JSON.stringify(await roomStatus(v)));
  }
  await mem('B data');
  await sections({ host, a: app, b: m, all });
  return { host, m, app, all };
}

// ---------------------------------------------------------------- run

async function finish(code) {
  clearInterval(memTimer);
  for (const f of started.reverse()) await Promise.resolve(f()).catch(() => {});
  for (const b of chromes) await b.close().catch(() => {});
  process.exit(code);
}
/**
 * `--lock FILE`: one browser or app run on the machine at a time. Waits while another task holds
 * the file (up to 20 minutes old), then holds it until the run ends.
 */
async function takeLock() {
  const lock = arg('lock', '');
  if (!lock) return;
  let waited = 0;
  for (;;) {
    let who = '';
    let age = Infinity;
    try {
      who = readFileSync(lock, 'utf8').trim();
      age = Date.now() - statSync(lock).mtimeMs;
    } catch {
      /* free */
    }
    if (!who || age > 20 * 60_000) break;
    if (!(waited++ % 20)) console.log(`waiting for ${lock}: ${who} (${Math.round(age / 60_000)} min)`);
    await sleep(3000);
  }
  writeFileSync(lock, `session-cross smoke ${new Date().toISOString()}`);
  started.unshift(() => rmSync(lock, { force: true }));
}

let code = 1;
await takeLock();
watchMem(() => {
  results.push({ name: `memory stays under ${MEM_LIMIT_MB} MB (${memStep})`, ok: false });
  void finish(1);
});
try {
  if (CASES.includes('A')) {
    caseName = 'A';
    const ctx = await caseA();
    await caseAData(ctx);
    await caseARest(ctx);
  }
  if (CASES.includes('B')) {
    caseName = 'B';
    await caseB();
  }
  caseName = '';
  check('no page errors', errors.length === 0, errors.slice(0, 6).join(' | '));
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed; memory peak: browsers ${memPeak.browser} MB, app ${memPeak.app} MB`);
  for (const f of failed) console.log(`  FAIL ${f.name}`);
  code = failed.length ? 1 : 0;
} catch (e) {
  console.error(e);
} finally {
  await finish(code);
}
