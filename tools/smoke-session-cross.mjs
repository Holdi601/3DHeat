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
 * look here and follow (yes / no / release, any camera input frees, the eye), roles, video for a member,
 * Paint / Cloud on the app's native viewport with the members' heat the same, and a member
 * coming back after its connection dropped. Also: the game's unit list and unit models shared
 * with the map (members name the unit and make its figure from the shared model, are told when they lack the
 * host's models, and draw game models or simple figures as the host picks them; Choose parts
 * and the panel's tick list; shared items leave the list), the host switching maps and back
 * (members follow, from their cache the second time, asked nothing), the tactics board (place
 * with a click, draw with a drag, move and erase someone else's figure, two at once, play,
 * Clear), the match replay (Match tab playing by itself, an event jump, following a unit and
 * the X), team heat and difference as Paint, Cloud and Bars (their shape from another member), directional heat and the time window
 * (the same picture for the browsers, and different from the spots), the top and isometric
 * views with the cut under full sync, a finding of Insights and the caster's moment with its
 * subtitle; and in case A four more browser members (`--crowd N`, one browser, a context each)
 * on one invite link with N uses: roster, data, a mode, playback, marks and the board for all.
 *
 *   node tools/smoke-session-cross.mjs [--case A|B|AB] [--only roles,sync,...] [--shots DIR]
 *        [--exe 3dheat-app.exe] [--serve 3dheat.exe] [--demo DIR] [--out DIR] [--headed]
 *        [--lock FILE] [--mem-limit MB] [--mem-total MB] [--mem-trace] [--swiftshader]
 *        [--crowd N] [--no-app] [--impair DELAY,JITTER,LOSS]
 *
 * `--impair 120,40,0.03`: every browser member reaches the session through `tools/net-impair.mjs`
 * (one-way delay and jitter in ms, the share of packets lost and sent again), as a member far
 * away over the internet does; the host stays on this PC. The proxies' figures print at the end.
 *
 * `--no-app`: case B with a second browser in the app's place - no window opens, for a PC
 * where someone is playing. The app's own pictures are not read back (its native viewport is
 * not in the page's capture): the browsers' pictures are compared, the app's are screenshots.
 * With the crowd the browsers need about 5 GB: `--mem-limit 7000 --mem-total 9500`.
 *
 * The caster with the app in the session (`caster`; alone: `--only casterfreeze`): a browser films and the app takes
 * the moment in with DevTools let go - attached, the app's WebView2 grows by gigabytes as soon as it films (measured:
 * without DevTools it keeps its memory, stays in the session and shows the same moment and subtitle).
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
import { chromium } from './browser-guard.mjs';
import { impair } from './net-impair.mjs';
import { apart, motionOf as playMotionOf, playState, sample } from './playback-motion.mjs';
import { ownAppEnv, RELAY_OFF } from './own-app-env.mjs';
import { tickAgreement } from './share-agree.mjs';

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
const NO_APP = process.argv.includes('--no-app');
const PASSWORD = 'cross smoke password 1234';
const APP_PORT = 7878;
if (!existsSync(join(DEMO, 'tanks.parquet'))) throw new Error(`no demo data in ${DEMO}: node tools/demo-data.mjs ${DEMO}`);
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
/** This probe's WebView2 processes (by their folder under OUT): they outlive the app they belonged to. */
const stopStrays = () =>
  new Promise((r) => {
    const out = OUT.replace(/'/g, "''");
    execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', `Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" | ? { $_.CommandLine -and $_.CommandLine.Contains('${out}') } | % { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`], () => r());
  });
await stopStrays();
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

/** A glb of one box (`size` metres): a level a member may or may not have; `unit`: a unit model's tree (unit > lod0 > hull). */
function glbBox(size, unit = false) {
  const h = size / 2;
  const pos = new Float32Array([-h, 0, -h, h, 0, -h, h, 0, h, -h, 0, h, -h, 2, -h, h, 2, -h, h, 2, h, -h, 2, h]);
  const idx = new Uint16Array([0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 1, 5, 6, 1, 6, 2, 2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0]);
  const bin = Buffer.concat([Buffer.from(pos.buffer), Buffer.from(idx.buffer)]);
  const json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: unit ? [{ name: 'unit', children: [1] }, { name: 'lod0', children: [2] }, { name: 'hull', mesh: 0 }] : [{ name: 'ground', mesh: 0 }],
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
// The game's unit list and its unit models: what the host's room also needs (members lack both).
put('synthgame/catalog.json', JSON.stringify({ format: '3dheat-catalog', version: 1, game: 'synthgame', items: [{ id: 'tank_a', name: 'Tank A', kind: 'tank', class: 'mbt', domain: 'ground' }] }));
// A pack's unit files lie beside its model-pack.json (the servers take no sub-folders: the app's own server then
// listed the game with no units, and the host drew none of the models it shared).
put('model-packs/synthgame/model-pack.json', JSON.stringify({ format: '3dheat-model-pack', version: 1, game: 'synthgame', units: { tank_a: { file: 'tank_a.glb', name: 'Tank A', aliases: ['t-72b3'], domain: 'ground', kind: 'mbt' } } }));
put('model-packs/synthgame/tank_a.glb', glbBox(3, true));

// ---------------------------------------------------------------- the app

/** The app, its window driven over WebView2's DevTools port; `args` after the exe. */
async function startApp(label, args = [], cdp = 9440 + Math.floor(Math.random() * 40), levels = LEVELS) {
  const dir = join(OUT, label);
  mkdirSync(dir, { recursive: true });
  const proc = spawn(EXE, args, {
    env: {
      ...ownAppEnv(dir),
      // A window the probe drives may be behind others: drawn and timed as if in front.
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `${RELAY_OFF} --remote-debugging-port=${cdp} --disable-features=CalculateNativeWinOcclusion --disable-renderer-backgrounding --disable-background-timer-throttling`,
      // The app's own session state, Library and levels: none of this PC's.
      HEAT3D_LEVELS: levels,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  // The app with its WebView2 processes (they outlive the app's own and keep its folder).
  started.push(() => new Promise((r) => execFile('taskkill', ['/PID', String(proc.pid), '/T', '/F'], () => r())).then(() => proc.kill()));
  const app = { label, proc, log: '', cdp };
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
  // A fresh data folder: the app's first question ("Where are your maps?") - the probe's levels are in use already.
  const notNow = app.page.locator('.dialog-scrim').getByRole('button', { name: 'Not now' });
  if (await notNow.waitFor({ timeout: 8000 }).then(() => true, () => false)) await notNow.click();
  app.origin = new URL(app.page.url()).origin;
  return app;
}

function watch(v) {
  v.page.on('pageerror', (e) => errors.push(`${v.label}: ${e.message} (${(e.stack ?? '').split(String.fromCharCode(10)).slice(1, 4).join(' ').trim()})`));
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
$kids = @{}; foreach ($p in $all) { if ($p.Name -notmatch '^(chrome|msedgewebview2|3dheat)') { continue }; if (-not $kids[[int]$p.ParentProcessId]) { $kids[[int]$p.ParentProcessId] = @() }; $kids[[int]$p.ParentProcessId] += [int]$p.ProcessId }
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
const IMPAIR = arg('impair', '');
/** Proxies by the address they stand in front of (`--impair`). */
const proxies = new Map();
/** A member's address through an impairing proxy (`--impair`): same host, the proxy's port. */
async function viaNet(url) {
  if (!IMPAIR) return url;
  const [delay = 80, jitter = 40, loss = 0.02] = IMPAIR.split(',').map(Number);
  const u = new URL(url);
  const key = `${u.hostname}:${u.port || 443}`;
  if (!proxies.has(key)) {
    proxies.set(key, impair({ target: key, host: u.hostname, delay, jitter, loss, seed: proxies.size + 1 }));
    started.push(async () => {
      const p = await proxies.get(key);
      console.log(`impaired ${key} (${IMPAIR}): ${JSON.stringify(p.stats)}`);
      await p.close();
    });
  }
  u.port = String((await proxies.get(key)).port);
  return u.toString();
}

async function browserMember(label, url, direct = false) {
  if (!direct) url = await viaNet(url);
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
/** The playing session video's picture, cut to 64 x 36 (RGBA), or null. */
const videoPixels = (v) =>
  S(v, () => {
    const x = [...document.querySelectorAll('video')].find((e) => e.videoWidth > 0);
    if (!x) return null;
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 36;
    const g = c.getContext('2d');
    g.drawImage(x, 0, 0, 64, 36);
    return Array.from(g.getImageData(0, 0, 64, 36).data);
  });
/** Mean difference a channel (0-255) of two such pictures; 0 when one is missing. */
const pixelDiff = (p, q) => {
  if (!p || !q || p.length !== q.length) return 0;
  let d = 0;
  for (let i = 0; i < p.length; i += 4) for (let k = 0; k < 3; k++) d += Math.abs(p[i + k] - q[i + k]);
  return d / ((p.length / 4) * 3);
};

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
  // The app hosts a session by itself (hosting.rs): its window joins as the host with no click
  // (as "Host": the name set above counts from the next join, so leave and join again by the panel's button).
  check('the app hosts by itself: its window joins its session as the host', await until(app, () => window.__heat3dSession.store.getState().state === 'joined' && window.__heat3dSession.store.getState().role === 'host', null, 40_000));
  await S(app, () => window.__heat3dSession.client.leave());
  await app.page.locator('.session-btn').click();
  await app.page.getByTestId('app-host-start').click();
  check("the app's session joined again from its panel, as the host", await until(app, () => window.__heat3dSession.store.getState().state === 'joined' && window.__heat3dSession.store.getState().role === 'host', null, 40_000), JSON.stringify(await ss(app).then((s) => [s.state, s.role, s.error])) + (app.log ?? '').slice(-600));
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
  return { app, m1, m2, all, link };
}

const hostAsk = (v) => S(v, () => document.querySelector('[data-testid="room-host-ask"]')?.textContent ?? '');
const memberAsk = (v) => S(v, () => document.querySelector('[data-testid="room-member-ask"]')?.textContent ?? '');
const roomStatus = (v) => S(v, () => window.__heat3dSession.room.useMemberRoom.getState().status);
async function okConfirms(v) {
  for (let i = 0; i < 4; i++) {
    await sleep(400);
    await tickAgreement(v.page);
    const b = v.page.locator('.confirm .dialog-actions button.primary');
    if (await b.isVisible().catch(() => false)) await b.click();
  }
}
/** The levels folder picked in the map section (the app has no local catalogue server), then a map shown. */
async function showMap(v, name) {
  const head = v.page.getByText('Map and background').first();
  const inp = v.page.locator('.section input[webkitdirectory]');
  const pick = v.page.locator('.section select').filter({ hasText: /Crossmap/ });
  // The folder is picked once; then only the map (its button reads "This map is shown" until another is picked).
  for (let i = 0; i < 6 && !(await pick.count()); i++) {
    if (await inp.count()) await inp.first().setInputFiles(LEVELS);
    else await head.click();
    await sleep(1000);
  }
  await pick.first().selectOption({ label: name });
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
  // Over a bad line what each member lacks arrives a piece at a time (their presence frames): the question grows with it.
  await until(app, () => {
    const q = document.querySelector('[data-testid="room-host-ask"]')?.textContent ?? '';
    return /crossmap/.test(q) && /tanks\.parquet/.test(q) && /Names of the units/.test(q) && /Models:/.test(q);
  }, null, 30_000);
  const ask = await hostAsk(app);
  check('the question names the map and the data', /crossmap/.test(ask) && /tanks\.parquet/.test(ask), ask);
  check("the question names the game's unit list and unit models too", /Names of the units/.test(ask) && /Models:/.test(ask), ask);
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
  check("the map's unit list and unit models come with it", /unit list/.test(await memberAsk(m1)) && /unit models/.test(await memberAsk(m1)), await memberAsk(m1));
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
  await unitChecks(app, [m1, m2]);
  await sharedListChecks(app);
  // The host switches maps: members follow; what they lack is asked about again.
  await showMap(app, 'Crossmap2');
  await mapSwitchChecks(app, [m1, m2], 'decline');
}

// ---------------------------------------------------------------- the unit list, the models, the map followed

/** Each member names the host's unit from the shared unit list and makes its figure from the shared model. */
async function unitChecks(host, members) {
  for (const v of members) {
    let name = '';
    for (let i = 0; i < 20 && name !== 'Tank A'; i++) {
      name = await S(v, () => window.__heat3dSession.room.unitName('tank_a')).catch((e) => String(e));
      if (name !== 'Tank A') await sleep(500);
    }
    check(`${v.name}: the shared unit list names the host's unit`, name === 'Tank A', name);
    const fig = await S(v, () => window.__heat3dSession.room.unitModel('synthgame', 'tank_a')).catch((e) => ({ error: String(e) }));
    check(`${v.name}: the shared unit model makes the unit's figure`, fig.loaded === true, JSON.stringify(fig));
  }
  const kinds = await S(host, () => window.__heat3dSession.room.useRoom.getState().doc.needs.map((n) => n.kind).sort().join(','));
  check("the host's room names the map, the unit list, the unit models and the data", kinds === 'catalog,data,level,model-pack', kinds);
  await modelChoiceChecks(host, members);
}

/**
 * The unit models: game models by default where a pack has the unit; members draw what the host draws (the host's
 * choice in its room), and the line under the choice says so.
 */
async function modelChoiceChecks(host, members) {
  const um = (v) => S(v, () => window.__heat3dSession.room.unitModels()).catch((e) => ({ status: String(e) }));
  // The demo data's T-72B3s are the pack's `tank_a` (its alias): drawn as that model, by the host (from what it
  // shared, when its own server hands out no packs) and by every member alike.
  const inUse = (x) => /Game models for \d+ of \d+ units/.test(x.status ?? '');
  const ready = await until(host, () => window.__heat3dSession.room.unitModels().then((x) => /Game models for/.test(x.status)), null, 30_000);
  const h = await um(host);
  check('the host draws game models by default', ready && h.choice === '' && inUse(h), JSON.stringify(h));
  for (const v of members) {
    await until(v, () => window.__heat3dSession.room.unitModels().then((x) => /Game models for/.test(x.status)), null, 30_000);
    const x = await um(v);
    check(`${v.name} draws the host's game models too, and is told so`, x.choice === '' && inUse(x) && x.status === h.status, `${JSON.stringify(x)} vs host ${h.status}`);
  }
  await S(host, () => window.__heat3dSession.room.setUnitModels('figures'));
  for (const v of members) {
    const ok = await until(v, () => window.__heat3dSession.room.unitModels().then((x) => x.choice === 'figures' && x.host?.choice === 'figures'), null, 15_000);
    check(`the host picks simple figures: ${v.name} follows`, ok, JSON.stringify(await um(v)));
  }
  await S(host, () => window.__heat3dSession.room.setUnitModels(''));
  for (const v of members) {
    const ok = await until(v, () => window.__heat3dSession.room.unitModels().then((x) => x.choice === ''), null, 15_000);
    check(`and back to game models: ${v.name} follows`, ok, JSON.stringify(await um(v)));
  }
  // Model detail travels with the figures' view: the host picks High, every member draws High; then back.
  for (const want of ['high', 'auto']) {
    await S(host, (w) => window.__heat3dSession.room.setModelDetail(w), want);
    for (const v of members) {
      const ok = await until(v, (w) => window.__heat3dSession.room.modelDetail().then((x) => x === w), want, 15_000);
      check(`model detail ${want}: ${v.name} follows the host`, ok, await S(v, () => window.__heat3dSession.room.modelDetail()).catch(String));
    }
  }
}

const listText = (v, id) => S(v, (id) => document.querySelector(`[data-testid="${id}"]`)?.textContent ?? '', id);
/** What is shared leaves the list of what can be shared and shows in the Shared list. */
async function sharedListChecks(host) {
  await openPanel(host);
  const ok = await until(host, () => {
    const done = document.querySelector('[data-testid="share-done"]')?.textContent ?? '';
    return /crossmap/.test(done);
  }, null, 15_000);
  const done = await listText(host, 'share-done');
  const can = await listText(host, 'share-can');
  check('the shared map, unit list and models are in the Shared list', ok && /unit list|catalog/i.test(done) && /model/i.test(done), done);
  check('and no longer in the list of what can be shared', !/crossmap(?!2)/.test(can) && !/Tank|synthgame unit/i.test(can), can);
  await shot(host, 'shared-list');
  await closePanel(host);
}

const roomLevelHave = (v) => S(v, () => {
  const r = window.__heat3dSession.room;
  const d = r.useRoom.getState().doc;
  const n = d.needs.find((x) => x.id === d.level);
  return n ? `${n.name}:${r.useMemberRoom.getState().status[n.id] ?? '-'}` : '';
});

/**
 * The host showed another map (`crossmap2`): members lack it; `how` the host answers - 'decline' (Don't share,
 * then the panel's Share), 'all' (Allow all), 'parts' (Choose parts: the map only). Then back to the first map,
 * which every member loads again by itself (from its browser's cache), asked nothing.
 */
async function mapSwitchChecks(host, members, how) {
  check('the host shows the second map', await until(host, () => /crossmap2/.test(JSON.stringify(window.__heat3dSession.room.useRoom.getState().doc.needs.find((n) => n.kind === 'level') ?? '')), null, 30_000));
  check("the host is asked again for the new map, naming who lacks it", await until(host, (names) => {
    const t = document.querySelector('[data-testid="room-host-ask"]')?.textContent ?? '';
    return /crossmap2/.test(t) && names.every((n) => t.includes(n));
  }, members.map((m) => m.name), 30_000), await hostAsk(host));
  await shot(host, 'map2-asked');
  if (how === 'decline') {
    await host.page.getByTestId('room-host-decline').click();
    for (const v of members) check(`"Don't share": ${v.name} is told the host is not sharing the new map, not asked to download`, await until(v, () => /crossmap2/.test(document.querySelector('[data-testid="room-member-not-sharing"]')?.textContent ?? '') && !document.querySelector('[data-testid="room-member-ask"]'), null, 20_000), `${await memberAsk(v)} | ${await roomLevelHave(v)}`);
    await shot(members[0], 'map2-missing');
    await openPanel(host);
    await host.page.getByTestId('share-level').click();
    await okConfirms(host);
    await closePanel(host);
  } else if (how === 'parts') {
    await host.page.getByTestId('room-host-choose').click();
    await tickAgreement(host.page);
    await host.page.getByTestId('room-host-share-parts').click();
    await okConfirms(host);
  } else {
    await tickAgreement(host.page);
    await host.page.getByTestId('room-host-share').click();
    await okConfirms(host);
  }
  for (const v of members) {
    check(`${v.name} is asked to download the new map`, await until(v, () => /crossmap2/.test(document.querySelector('[data-testid="room-member-ask"]')?.textContent ?? ''), null, 30_000), await memberAsk(v));
    await v.page.getByTestId('room-member-yes').click().catch(() => undefined);
  }
  for (const v of members) check(`${v.name} follows the host to the new map`, await until(v, () => {
    const r = window.__heat3dSession.room;
    const d = r.useRoom.getState().doc;
    return /crossmap2/.test(JSON.stringify(d.needs.find((n) => n.id === d.level))) && r.useMemberRoom.getState().status[d.level] === 'have';
  }, null, 60_000), await roomLevelHave(v));
  await shot(members[members.length - 1], 'map2-loaded');
  // Back to the first map: everyone has it already (fetched before), loaded at once, nobody asked.
  await showMap(host, 'Crossmap');
  for (const v of members) check(`${v.name} follows the host back to the first map by itself, asked nothing`, await until(v, () => {
    const r = window.__heat3dSession.room;
    const d = r.useRoom.getState().doc;
    return /"crossmap"/.test(JSON.stringify(d.needs.find((n) => n.id === d.level)?.name ?? '')) && r.useMemberRoom.getState().status[d.level] === 'have' && !document.querySelector('[data-testid="room-member-ask"]');
  }, null, 60_000), `${await roomLevelHave(v)} ${await memberAsk(v)}`);
  check('the host is asked nothing for the map it went back to', await until(host, () => !document.querySelector('[data-testid="room-host-ask"]'), null, 15_000), await hostAsk(host));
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
  // ------------------------------------------------ full sync (as a member joins): everything goes in, nobody is asked
  for (const v of [a, b]) await syncOn(v, { on: true, own: [], ask: true });
  await sleep(1500);
  const asked = [];
  for (const v of [a, b]) await S(v, () => {
    window.__asked = 0;
    clearInterval(window.__askedI);
    window.__askedI = setInterval(() => { if (document.querySelector('.session-sync-card')) window.__asked++; }, 50);
  });
  await patchSlice(host, 'heat', { radius: 6.5 });
  await setSlice(host, 'mode', 'heat-lines');
  await patchSlice(host, 'figures', { figureScale: 1.5 });
  await setSlice(host, 'timeline', { ...(await slice(host, 'timeline')), mode: 'play' });
  await seek(host, 7);
  await setSlice(host, 'play', { ...(await slice(host, 'play')), speed: 3 });
  await same(all, `${host.label} (host) -> members in full sync: heat, mode, figures, time window, playback`, async (v) => [(await slice(v, 'heat')).radius, await slice(v, 'mode'), (await slice(v, 'figures')).figureScale, (await slice(v, 'timeline')).mode, (await slice(v, 'play')).speed, Math.round((await playTime(v)) * 10) / 10]);
  for (const v of [a, b]) asked.push(await S(v, () => { clearInterval(window.__askedI); return window.__asked; }));
  check('full sync asks nobody anything ("Apply too" never shows)', asked.every((x) => x === 0), JSON.stringify(asked));
  // ------------------------------------------------ a part kept to oneself (the panel's tick list): asked about
  await openPanel(a);
  await a.page.locator('.session-sync-parts summary').click();
  await a.page.locator('.session-sync-parts input[data-part="heat"]').uncheck();
  await closePanel(a);
  await openPanel(b);
  await b.page.locator('.session-sync-parts summary').click();
  await b.page.locator('.session-sync-parts input[data-part="heat"]').uncheck();
  await closePanel(b);
  check('unticking "the heat settings" keeps them to oneself', (await ss(a)).sync.own.includes('heat') && (await ss(b)).sync.own.includes('heat'), JSON.stringify((await ss(a)).sync));
  await patchSlice(host, 'heat', { radius: 7.5 });
  await setSlice(host, 'mode', 'heat-simple');
  const pa = await until(a, () => !!window.__heat3dSession.store.getState().syncPending, null, 10_000);
  check(`${host.label} (host) -> a member keeping the heat to itself: that change is asked about, the rest goes in`, pa && (await slice(a, 'heat')).radius !== 7.5 && (await slice(a, 'mode')) === 'heat-simple', JSON.stringify(await pending(a)));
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
  check(`${b.label}: "Ignore all from now on" stops the questions, sync stays on`, (await ss(b)).sync.on && !(await ss(b)).sync.ask);
  await patchSlice(host, 'heat', { radius: 9.5 });
  await sleep(2000);
  check(`${b.label}: the host's heat changes now stay away without a question`, (await slice(b, 'heat')).radius !== 9.5 && !(await pending(b)));
  await syncOn(b, { on: false });
  await setSlice(host, 'mode', 'heat-teams');
  await patchSlice(b, 'heat', { radius: 3.25 });
  await sleep(2000);
  check(`${b.label} out of sync: the host's changes stay away, its own reach nobody`, (await slice(b, 'mode')) !== 'heat-teams' && (await slice(host, 'heat')).radius !== 3.25 && (await slice(a, 'heat')).radius !== 3.25);
  await syncOn(b, { on: true, own: [], ask: true });
  await syncOn(a, { own: [], ask: true });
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

/**
 * Each viewer's playback over `ms`, a frame at a time: how evenly its playhead moves (a hop: a frame that moved
 * the time more or less than the frame's length at the speed, in ms of the clock), its frame times, and where it
 * is against the server's clock (data time less speed x server time: the same for everyone on one clock).
 */
async function playMotion(views, ms, what = 'play') {
  const runs = await Promise.all(views.map((v) => S(v, sample, { ms, what })));
  const motion = runs.map(playMotionOf);
  const gap = apart(motion);
  return { runs, motion, gap };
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
  // One clock for everyone, moving evenly: no hops, and everyone on the same line of the server's clock.
  const { runs, motion, gap } = await playMotion(all, 6000);
  console.log(`  playback motion (${IMPAIR || 'no impairment'}): ${JSON.stringify(motion.map((m, i) => ({ who: all[i].label, hopMs: m.hopMs, p99: m.p99, max: m.max, frames: m.frames, apartMs: gap[i] })))}`);
  check("playing, every viewer's playhead moves evenly (no frame jumps it by more than 25 ms of the clock)", motion.every((m) => m.hopMs <= 25 && m.frames > 30), JSON.stringify(motion.map(({ line, ...m }) => m)));
  const same = gap.every((d) => Math.abs(d) <= 60);
  check('playing, everyone shows the same moment of the one clock (within 60 ms)', same, JSON.stringify(gap));
  if (!same || motion.some((m) => m.hopMs > 25)) for (let i = 0; i < all.length; i++) console.log(`    ${all[i].label} plays: ${JSON.stringify(playState(runs[i]))}`);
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
  // The host drags the timeline back and forth (paused): the members follow while it drags, and end where it let go.
  const others = all.filter((v) => v !== host);
  for (const v of others) await S(v, () => {
    window.__drag = [];
    clearInterval(window.__dragI);
    window.__dragI = setInterval(() => window.__drag.push(window.__heat3dSession.client.engine.live.playhead), 40);
  });
  await S(host, async () => {
    const tl = document.querySelector('.scrub input[type=range]');
    const set = (x) => {
      const proto = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
      proto.set.call(tl, String(x));
      tl.dispatchEvent(new Event('input', { bubbles: true }));
    };
    tl.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    for (const x of [13, 15, 18, 22, 26, 30, 26, 21, 17, 14, 16, 19, 23.25]) {
      set(x);
      await new Promise((r) => setTimeout(r, 70));
    }
    window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
  });
  await sleep(2000);
  for (const v of others) {
    const d = await S(v, () => { clearInterval(window.__dragI); return window.__drag; });
    const moves = d.filter((x, i) => i && Math.abs(x - d[i - 1]) > 1e-3).length;
    const peak = Math.max(...d);
    const end = await playTime(v);
    const back = d.slice(d.indexOf(peak)).some((x) => x < 20);
    check(`${v.label} follows the host's drag of the timeline as it drags (both ways), and ends where it let go`, moves >= 6 && peak > 24.5 && back && Math.abs(end - 23.25) < 1e-3, JSON.stringify({ moves, peak, back, end }));
  }
  await setSlice(host, 'mode', 'heat-simple');
  await setSlice(host, 'timeline', { ...(await slice(host, 'timeline')), mode: 'all' });
  await sleep(1500);
}

const pins = (v) => S(v, () => window.__heat3dSession.marks.getState().doc.pins.map((p) => p.text).sort().join(','));
const strokeIds = (v) => S(v, () => window.__heat3dSession.marks.getState().doc.strokes.map((x) => x.id).sort().join(','));
/** What a member's screen shows of the marks (not its store: a picture left standing is what people see). */
const drawnMarks = (v) => S(v, () => ({ strokes: document.querySelectorAll('svg.session-marks .mark-stroke:not(.draft)').length, pins: document.querySelectorAll('svg.session-marks .mark-pin').length }));
const allDrawn = (views) => Promise.all(views.map(drawnMarks));
/** Waits until every view's screen passes `ok` (the frame after the change). */
async function screensUntil(views, ok, ms = 8000) {
  const end = Date.now() + ms;
  let d;
  do {
    d = await allDrawn(views);
    if (d.every(ok)) return [true, d];
    await sleep(300);
  } while (Date.now() < end);
  return [false, d];
}
async function markChecks({ host, a, b, all }) {
  // As people use it: the others are not drawing (their mark tool is off) while someone erases.
  for (const v of all) await S(v, () => window.__heat3dSession.marks.getState().setTool('off'));
  for (const v of all) for (const k of [1, 2]) await S(v, (txt) => window.__heat3dSession.marks.getState().addPin({ x: Math.random() * 50, y: 0, z: 2 }, txt, txt, window.__heat3dSession.browserKey()), `${v.label}-${k}`);
  for (const v of all) await S(v, (txt) => window.__heat3dSession.marks.getState().addStroke([{ x: 0, y: 1, z: 0 }, { x: 10, y: 1, z: 5 }, { x: 20, y: 1, z: 0 }], txt, window.__heat3dSession.browserKey()), `${v.label}-line`);
  const want = all.flatMap((v) => [`${v.label}-1`, `${v.label}-2`]).sort().join(',');
  await same(all, "everyone's marks", pins);
  await same(all, "everyone's drawings", strokeIds);
  check("everyone sees everyone's marks", (await pins(host)) === want, await pins(host));
  let [ok, d] = await screensUntil(all, (x) => x.strokes === all.length);
  check("everyone's screen shows everyone's drawings", ok, JSON.stringify(d));
  await openPanel(a);
  await clickText(a, 'Erase mine');
  const left = all.filter((v) => v !== a).flatMap((v) => [`${v.label}-1`, `${v.label}-2`]).sort().join(',');
  await sleep(1500);
  check(`"Erase mine" from ${a.label} reaches everyone`, (await Promise.all(all.map(pins))).every((x) => x === left), (await Promise.all(all.map(pins))).join(' | '));
  [ok, d] = await screensUntil(all, (x) => x.strokes === all.length - 1);
  check(`"Erase mine" from ${a.label}: its drawing is gone from every screen, the others' stay`, ok, JSON.stringify(d));
  await openPanel(host);
  await clickText(host, 'Erase all');
  await host.page.getByRole('button', { name: 'Erase all' }).last().click().catch(() => undefined);
  await sleep(1500);
  check(`"Erase all" from ${host.label} clears everyone's, for everyone`, (await Promise.all(all.map(pins))).every((x) => x === ''));
  [ok, d] = await screensUntil(all, (x) => x.strokes === 0 && x.pins === 0);
  check(`"Erase all" from ${host.label}: no mark left on anyone's screen`, ok, JSON.stringify(d));
  // A member's connection drops and comes back: by the server's log (resume), then by its whole state
  // (a snapshot: the member's own count of what it has seen gone) - nothing erased comes back.
  for (const fresh of [false, true]) {
    const me = b.me;
    await S(b, (fresh) => {
      if (fresh) window.__heat3dSession.store.getState().patch({ seq: 0 });
      window.__heat3dSession.client.ws.close();
    }, fresh);
    const back = await until(b, (me) => window.__heat3dSession.store.getState().state === 'joined' && window.__heat3dSession.store.getState().me === me, me, 30_000);
    await sleep(2500);
    [ok, d] = await screensUntil(all, (x) => x.strokes === 0 && x.pins === 0, 3000);
    check(`${b.label} back after a drop (${fresh ? 'whole state' : 'from the log'}): erased marks stay gone everywhere`, back && ok && (await Promise.all(all.map(pins))).every((x) => x === '') && (await Promise.all(all.map(strokeIds))).every((x) => x === ''), JSON.stringify([back, d]));
  }
  await sleep(3000);
  check('erased marks do not come back', (await Promise.all(all.map(pins))).every((x) => x === ''));
  // A drawing (a line in the world) both ways.
  await S(a, () => window.__heat3dSession.marks.getState().addStroke([{ x: 0, y: 1, z: 0 }, { x: 30, y: 1, z: 30 }], 'line', window.__heat3dSession.browserKey()));
  const strokes = (v) => S(v, () => window.__heat3dSession.marks.getState().doc.strokes?.length ?? -1);
  await same(all, `a drawing from ${a.label}`, strokes);
  for (const v of all) await closePanel(v);
  await drawWhilePlaying({ host, a, all });
}

/** One line drawn by hand with the Draw tool while the session plays: whole, the same for everyone, where it was drawn. */
async function drawWhilePlaying({ host, a, all }) {
  await S(host, () => window.__heat3dSession.marks.getState().removeWhere(() => true));
  await same(all, 'marks cleared before drawing while playing', strokeIds);
  // The members take the host's changes without asking (the panel's default asks; the sync section answers it).
  for (const v of all) if (v !== host) await syncOn(v, { on: true });
  await engineDo(host, (e) => e.frameDataset?.(true));
  await setSlice(host, 'mode', 'heat-simple');
  await setSlice(host, 'timeline', { ...(await slice(host, 'timeline')), mode: 'play' });
  await sleep(1000);
  await seek(host, 2);
  await setSlice(host, 'play', { playing: true, speed: 4, reverse: false, n: 1 });
  const p0 = await playTime(a);
  check(`playing reaches ${a.label}`, await until(a, (p0) => window.__heat3dSession.client.slices().find((s) => s.key === 'play').clock.time() > p0 + 0.5, p0, 10_000), JSON.stringify(await slice(a, 'play')));
  await openPanel(a);
  await clickText(a, 'Draw', { exact: true });
  await closePanel(a);
  const box = await S(a, () => {
    const r = window.__heat3dSession.client.engine.canvas.getBoundingClientRect();
    return { x: r.left, y: r.top, width: r.width, height: r.height };
  });
  // A loop by hand around the middle of the view, a move every 30 ms (as a mouse sends them).
  const at = (i) => ({ x: box.x + box.width * (0.5 + 0.12 * Math.cos(i / 8)), y: box.y + box.height * (0.55 + 0.1 * Math.sin(i / 8)) });
  const t0 = await playTime(a);
  // Meanwhile the host turns its camera slowly, and the member's follows it (sync's default).
  let turning = true;
  const turn = (async () => {
    for (let k = 0; turning; k++) {
      await engineDo(host, (e, k) => {
        const p = e.cameraPose();
        const yaw = 0.004;
        const f = p.forward;
        e.setCameraPose(p.position, { x: f.x * Math.cos(yaw) - f.z * Math.sin(yaw), y: f.y, z: f.x * Math.sin(yaw) + f.z * Math.cos(yaw) });
      }, k);
      await sleep(40);
    }
  })();
  await a.page.mouse.move(at(0).x, at(0).y);
  await a.page.mouse.down();
  const N = 50;
  for (let i = 1; i <= N; i++) {
    await a.page.mouse.move(at(i).x, at(i).y);
    await sleep(30);
  }
  turning = false;
  await turn;
  // Still drawing: the others watch the line grow (before it is let go).
  const others = all.filter((v) => v !== a);
  const growing = await Promise.all(others.map((v) => until(v, () => [...document.querySelectorAll('svg.session-marks .mark-stroke.live')].some((p) => (p.getAttribute('d') ?? '').length > 20), null, 6000)));
  check(`the others watch ${a.label}'s line grow while it is drawn`, growing.every(Boolean), JSON.stringify(growing));
  await a.page.mouse.up();
  const t1 = await playTime(a);
  check(`playback ran on while ${a.label} drew`, t1 - t0 > 1, `${t0} -> ${t1}`);
  const line = (v) => S(v, () => window.__heat3dSession.marks.getState().doc.strokes.map((s) => ({ id: s.id, n: s.points.length, p: s.points })));
  await same(all, `a line drawn by hand while playing, from ${a.label}`, line);
  const got = await line(a);
  const pts = got[0]?.p ?? [];
  const gaps = pts.slice(1).map((q, i) => Math.hypot(q.x - pts[i].x, q.y - pts[i].y, q.z - pts[i].z)).sort((x, y) => x - y);
  const med = gaps[Math.floor(gaps.length / 2)] ?? 0;
  check(`the line drawn while playing is whole (one line, every move in it)`, got.length === 1 && pts.length >= N * 0.8, JSON.stringify(got.map((x) => x.n)));
  check('the line drawn while playing has no jumps', gaps.length > 2 && med > 0 && gaps[gaps.length - 1] < med * 6, JSON.stringify({ med, max: gaps[gaps.length - 1] }));
  const [ok, d] = await screensUntil(all, (x) => x.strokes === 1);
  check('everyone sees the line drawn while playing', ok, JSON.stringify(d));
  await shot(a, 'drawn-while-playing');
  await S(a, () => window.__heat3dSession.marks.getState().setTool('off'));
  await setSlice(host, 'play', { ...(await slice(host, 'play')), playing: false });
  await setSlice(host, 'timeline', { ...(await slice(host, 'timeline')), mode: 'all' });
  await S(host, () => window.__heat3dSession.marks.getState().removeWhere(() => true));
  await sleep(1000);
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
    // The pointer swept across the view: on the other side it glides, not in tenth-of-a-second hops.
    // (Over the middle of the view, where the camera framed the data: the ray stays on the ground there.)
    const sweep = (async () => {
      const t0 = Date.now();
      for (let i = 0; Date.now() - t0 < 4000; i++) {
        await from.page.mouse.move(box.x + box.width * (0.42 + 0.16 * Math.sin(i / 25)), box.y + box.height * (0.5 + 0.06 * Math.sin(i / 13)));
        await sleep(30);
      }
    })();
    await sleep(500);
    const m = await motionOf(to, from.me);
    await sweep;
    // A hand's sweep speeds up and slows down (and the ground far off moves faster on screen): judged by the
    // frames it stands still (a stepped pointer stands still between its frames) and shakes back, not by its speed.
    check(`the pointer of ${from.label} moves smoothly on ${to.label}'s view`, !m.cursor.still && m.cursor.stalls < 0.2 && m.cursor.turns < 0.05, JSON.stringify(m.cursor));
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
  // Any camera input of its own takes the camera back (S5): a drag on the view, by hand.
  const box = await a.page.locator('canvas').first().boundingBox();
  await a.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await a.page.mouse.down({ button: 'right' });
  for (let i = 1; i <= 8; i++) await a.page.mouse.move(box.x + box.width / 2 + i * 12, box.y + box.height / 2);
  await a.page.mouse.up({ button: 'right' });
  await engineDo(host, (e) => e.setCameraPose({ x: 130, y: 45, z: -60 }, { x: 0, y: -0.3, z: -1 }));
  await sleep(2500);
  const fa = await pose(a);
  const sa = await ss(a);
  check(`following, a drag of ${a.label}'s own frees its camera (not pulled after the host)`, sa.followPeer === null && Math.hypot(fa.position.x - 130, fa.position.z + 60) > 2, JSON.stringify({ ...fa, peer: sa.followPeer, camera: sa.sync?.camera }));
  await S(a, (id) => window.__heat3dSession.client.followMember(id), host.me);
  await sleep(1500);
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
  await syncOn(a, { on: true });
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

// ---------------------------------------------------------------- the tactics board

/** A board's entities by collection: ids, figures with where they stand in each step (metres). */
const boardOf = (v) =>
  S(v, () => {
    const p = window.__heat3dSession.plan.getState().plan;
    const out = {};
    for (const [k, xs] of Object.entries(p)) {
      if (!Array.isArray(xs) || !xs.every((x) => x && typeof x === 'object' && 'id' in x)) continue;
      out[k] = xs.map((x) => x.id + (x.keys ? `@${Object.entries(x.keys).map(([s, q]) => `${s}:${Math.round(q.x)},${Math.round(q.z)}`).join('/')}` : '')).sort().join(';');
    }
    return out;
  });
const figuresOf = (v) => boardOf(v).then((b) => b.figures ?? '');
const canvasBox = (v) =>
  S(v, () => {
    const r = window.__heat3dSession.client.engine.canvas.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  });
/** Both editing roles (a draw-only member edits its own things; the checks move and erase others' too). */
async function elevate({ host, a, b }) {
  for (const v of [a, b]) if (!['elevated', 'admin'].includes((await ss(v)).role)) await S(host, (id) => window.__heat3dSession.client.admin('setRole', id, { role: 'elevated' }), v.me);
  for (const v of [a, b]) await until(v, () => ['elevated', 'admin'].includes(window.__heat3dSession.store.getState().role), null, 8000);
}

async function tacticsChecks({ host, a, b, all }) {
  await elevate({ host, a, b });
  for (const v of all) await syncOn(v, { on: true, camera: false });
  for (const v of all) await closePanel(v);
  await setSlice(host, 'tab', 'plan');
  await same(all, `the tactics board opened by ${host.label}`, (v) => slice(v, 'tab'));
  await sleep(2000);
  await S(host, () => window.__heat3dSession.plan.getState().clear());
  await same(all, 'a cleared board', figuresOf);
  // Everyone from the same place: the host's camera.
  const p = await pose(host);
  for (const v of all) if (v !== host) await engineDo(v, (e, p) => e.setCameraPose(p.position, p.forward), p);
  // Three people place a figure each with a click on the board.
  const nFig = (v) => S(v, () => window.__heat3dSession.plan.getState().plan.figures.length);
  let placed = 0;
  for (const [who, fx] of [[host, 0.4], [a, 0.5], [b, 0.6]]) {
    const before = await nFig(who);
    await S(who, () => window.__heat3dSession.plan.getState().setTool('place'));
    const box = await canvasBox(who);
    await who.page.mouse.click(box.x + box.w * fx, box.y + box.h * 0.55);
    const ok = await until(who, (n) => window.__heat3dSession.plan.getState().plan.figures.length > n, before, 6000);
    check(`${who.label} places a figure on the board with a click`, ok, JSON.stringify(await S(who, () => ({ tool: window.__heat3dSession.plan.getState().tool, kind: window.__heat3dSession.plan.getState().kind }))));
    if (ok) placed++;
  }
  await same(all, 'the figures three people placed', figuresOf);
  check('every board has the three figures', (await nFig(host)) === placed && placed === 3 && (await nFig(a)) === 3 && (await nFig(b)) === 3, `${await nFig(host)} ${await nFig(a)} ${await nFig(b)}`);
  for (const v of all) await shot(v, 'board-figures');
  // A freehand drawing: a drag with the pen.
  await S(b, () => window.__heat3dSession.plan.getState().setDrawStyle({ kind: 'pen' }));
  const nDraw = (v) => S(v, () => window.__heat3dSession.plan.getState().plan.drawings.length);
  const d0 = await nDraw(b);
  const box = await canvasBox(b);
  await b.page.mouse.move(box.x + box.w * 0.3, box.y + box.h * 0.3);
  await b.page.mouse.down();
  for (let i = 1; i <= 12; i++) await b.page.mouse.move(box.x + box.w * (0.3 + i * 0.03), box.y + box.h * (0.3 + i * 0.01));
  await b.page.mouse.up();
  const drew = await until(b, (n) => window.__heat3dSession.plan.getState().plan.drawings.length > n, d0, 5000);
  check(`${b.label} draws on the board with a drag`, drew, JSON.stringify(await S(b, () => ({ tool: window.__heat3dSession.plan.getState().tool, stroke: !!window.__heat3dSession.plan.getState().stroke }))));
  await same(all, `the drawing of ${b.label}`, nDraw);
  // Someone moves another's figure.
  const hostFig = await S(host, () => window.__heat3dSession.plan.getState().plan.figures[0]?.id);
  await S(a, (id) => {
    const s = window.__heat3dSession.plan.getState();
    s.setTool('select');
    s.select(id);
    s.startMove();
    window.__heat3dSession.plan.getState().click({ x: 77, y: 0, z: -33 }, null);
  }, hostFig);
  const where = (v) => S(v, (id) => { const f = window.__heat3dSession.plan.getState().plan.figures.find((x) => x.id === id); const k = f && (f.keys[0] ?? Object.values(f.keys)[0]); return k ? `${Math.round(k.x)},${Math.round(k.z)}` : null; }, hostFig);
  await same(all, `a figure moved by ${a.label}`, where);
  check('the moved figure stands where it was put, for everyone', (await where(host)) === '77,-33', await where(host));
  // The host drags it (60 frames a second for two seconds, 30 m): the others watch it glide, the document gets
  // only where it is let go.
  const watchers = all.filter((v) => v !== host);
  const drag = S(host, async (id) => {
    const s = window.__heat3dSession.plan.getState();
    s.setTool('select');
    s.select(id);
    s.beginDrag();
    const frame = () => new Promise((r) => requestAnimationFrame(r));
    for (let i = 1; i <= 120; i++) {
      window.__heat3dSession.plan.getState().dragPreview({ kind: 'move', d: { x: i * 0.25, y: 0, z: 0 } });
      await frame();
    }
    window.__heat3dSession.plan.getState().endDrag();
  }, hostFig);
  const seen = await Promise.all(watchers.map((v) => S(v, (id) => new Promise((res) => {
    const pts = [];
    const docAt = [];
    const t0 = performance.now();
    const docX = () => {
      const f = window.__heat3dSession.plan.getState().plan.figures.find((x) => x.id === id);
      const k = f && (f.keys[0] ?? Object.values(f.keys)[0]);
      return k ? k.x : null;
    };
    const step = () => {
      const t = performance.now();
      const p = window.__heat3dSession.boardShown(id);
      if (p) pts.push([p.x, p.y, p.z, t]);
      if (t - t0 > 900 && !docAt.length) docAt.push(docX());
      if (t - t0 < 2400) requestAnimationFrame(step);
      else res({ pts, mid: docAt[0] ?? null });
    };
    requestAnimationFrame(step);
  }), hostFig)));
  await drag;
  for (const [k, v] of watchers.entries()) {
    const pts = seen[k].pts;
    // The frames while it moves (from the first that moved to the last that did).
    const moved = pts.map((p, i) => (i && Math.hypot(p[0] - pts[i - 1][0], p[2] - pts[i - 1][2]) > 1e-4 ? i : -1)).filter((i) => i >= 0);
    // (Up to a metre before where it ends: it eases in there, slowing down by design.)
    const end = pts.at(-1) ?? [0, 0, 0];
    const span = (moved.length ? pts.slice(Math.max(0, moved[0] - 1), moved.at(-1) + 1) : []).filter((p) => Math.hypot(p[0] - end[0], p[2] - end[2]) > 1);
    const steps = [];
    for (let i = 1; i < span.length; i++) steps.push(Math.hypot(span[i][0] - span[i - 1][0], span[i][2] - span[i - 1][2]) / Math.max(1, span[i][3] - span[i - 1][3]));
    const mean = steps.reduce((a, b) => a + b, 0) / Math.max(1, steps.length);
    const stalls = steps.filter((x) => x < mean * 0.1).length / Math.max(1, steps.length);
    let back = 0;
    for (let i = 2; i < span.length; i++) if ((span[i][0] - span[i - 1][0]) * (span[i - 1][0] - span[i - 2][0]) < 0) back++;
    const turns = back / Math.max(1, span.length - 2);
    const stat = { frames: steps.length, mean: +(mean * 1000).toFixed(2), max: +(Math.max(0, ...steps) * 1000).toFixed(2), stalls: +stalls.toFixed(3), turns: +turns.toFixed(3) };
    check(`${v.label} watches ${host.label}'s drag glide (no hops, no shaking)`, steps.length > 30 && stalls < 0.2 && turns < 0.05, JSON.stringify(stat));
    check(`${v.label}'s board document gets no in-between places of the drag`, seen[k].mid !== null && Math.abs(seen[k].mid - 77) < 0.01, String(seen[k].mid));
  }
  const final = (v) => S(v, (id) => window.__heat3dSession.boardShown(id)?.x.toFixed(1) ?? null, hostFig);
  await same(all, `where ${host.label} let the dragged figure go`, (v) => where(v));
  // The glide eases onto the place it was let go: give it its last steps.
  let shown = [];
  for (let k = 0; k < 20 && !(shown = await Promise.all(all.map(final))).every((x) => x === '107.0'); k++) await sleep(100);
  check('it is shown where it was let go, for everyone', shown.every((x) => x === '107.0'), JSON.stringify(shown));
  // Two place at once: both kept.
  const n0 = await nFig(host);
  await Promise.all([host, b].map((v, i) => S(v, (i) => {
    const s = window.__heat3dSession.plan.getState();
    s.setTool('place');
    s.click({ x: -50 - i * 20, y: 0, z: 40 }, null);
  }, i)));
  await same(all, 'two figures placed at the same moment', figuresOf);
  check('both are kept', (await nFig(host)) === n0 + 2, ` -> ${await nFig(host)}`);
  // The eraser on someone else's figure.
  const bFig = await S(b, () => window.__heat3dSession.plan.getState().plan.figures.at(-1)?.id);
  await S(a, (id) => {
    const s = window.__heat3dSession.plan.getState();
    s.setTool('erase');
    const f = s.plan.figures.find((x) => x.id === id);
    const k = f.keys[0] ?? Object.values(f.keys)[0];
    s.click({ x: k.x, y: k.y, z: k.z }, id);
  }, bFig);
  await same(all, `a figure erased by ${a.label}`, figuresOf);
  check('the erased figure is gone for everyone', !!bFig && !(await figuresOf(b)).includes(bFig) && (await nFig(b)) === n0 + 1, `: ${await figuresOf(b)}`);
  // The board plays for everyone.
  await S(host, () => window.__heat3dSession.plan.getState().play(true));
  await same(all, `the board played by ${host.label}`, (v) => slice(v, 'boardplay').then((x) => x?.playing));
  // One clock for the board too: every viewer at the same moment of the plan, moving evenly.
  {
    const { runs, motion, gap } = await playMotion(all, 2500, 'board');
    console.log(`  board playback (${IMPAIR || 'no impairment'}): ${JSON.stringify(motion.map((m, i) => ({ who: all[i].label, hopMs: m.hopMs, p99: m.p99, frames: m.frames, apartMs: gap[i] })))}`);
    const playing = motion.filter((m) => m.frames > 10);
    check('the board plays on one clock: everyone within a frame (17 ms), moving evenly (no hop over 25 ms)', playing.length === all.length && gap.every((d) => Math.abs(d) <= 17) && motion.every((m) => m.hopMs <= 25), JSON.stringify({ gap, hops: motion.map((m) => m.hopMs) }));
    if (gap.some((d) => Math.abs(d) > 17)) for (let i = 0; i < all.length; i++) console.log(`    ${all[i].label} plays: ${JSON.stringify(playState(runs[i]))}`);
  }
  await S(host, () => window.__heat3dSession.plan.getState().play(false));
  await same(all, 'the board stopped', (v) => slice(v, 'boardplay').then((x) => x?.playing));
  // Erase all: the Clear button of the board's panel, asked first.
  await S(host, () => window.__heat3dSession.plan.getState().setTool('select'));
  const clear = host.page.getByRole('button', { name: 'Clear', exact: true }).first();
  const canClear = await clear.isVisible().catch(() => false);
  if (canClear) {
    await clear.click();
    await okConfirms(host);
  } else await S(host, () => window.__heat3dSession.plan.getState().clear());
  check("the board's Clear button is there for the host", canClear);
  await same(all, 'the board cleared', figuresOf);
  check('the cleared board is empty for everyone', (await Promise.all(all.map(nFig))).every((n) => n === 0) && (await Promise.all(all.map(nDraw))).every((n) => n === 0));
  await sleep(3000);
  check('cleared things do not come back', (await Promise.all(all.map(nFig))).every((n) => n === 0));
  await S(host, () => window.__heat3dSession.plan.getState().setTool('select'));
  for (const v of all) await S(v, () => window.__heat3dSession.plan.getState().setTool('select'));
  await setSlice(host, 'tab', 'heat');
  await sleep(1500);
}

// ---------------------------------------------------------------- the match replay

const followOf = (v) =>
  S(v, () => {
    const r = window.__heat3dSession.replay.getState();
    return r.follow === null ? null : `${r.follow}:${r.followUnit ?? ''}:${r.followMode}`;
  });
/**
 * Three seconds of a viewer's frames: its own camera and the shown camera of member `id`, a point a frame.
 * Smooth: no frame moves more than 3x the mean step (no steps or jumps), steps that stall (under a tenth of the
 * mean, a stepped picture stands still between frames) are fewer than a fifth, and the way it goes turns back in
 * under 5 % of the frames (two cameras fighting shake back and forth).
 */
async function motionOf(v, id) {
  const r = await S(v, (id) => new Promise((res) => {
    const cam = [];
    const peer = [];
    const cursor = [];
    const play = [];
    const markers = [];
    const t0 = performance.now();
    const h = window.__heat3dSession;
    const step = () => {
      const e = h.client.engine;
      const c = e.cameraPose().position;
      const t = performance.now();
      cam.push([c.x, c.y, c.z, t]);
      // (A build without it drew the frames as they came.)
      const s = h.shownPose ? h.shownPose(id) : h.presence.get(id)?.pose;
      if (s) peer.push([s.position.x, s.position.y, s.position.z, t]);
      const q = h.shownCursor ? h.shownCursor(id) : h.presence.get(id)?.cursor;
      if (q) cursor.push([q.x, q.y, q.z, t]);
      play.push([e.live.playhead, 0, 0, t]);
      // The other members' camera markers as drawn: the most opaque one this frame.
      let most = 0;
      for (const p of document.querySelectorAll('svg.session-presence path.peer-frustum')) {
        if (!p.getAttribute('d')) continue;
        const o = p.style.opacity === '' ? 1 : Number(p.style.opacity);
        most = Math.max(most, o);
      }
      markers.push(most);
      if (performance.now() - t0 < 3000) requestAnimationFrame(step);
      else res({ cam, peer, cursor, play, markers, here: document.querySelector('[data-testid="session-here"]')?.textContent ?? '' });
    };
    requestAnimationFrame(step);
  }), id);
  const judge = (pts) => {
    const steps = [];
    // Per millisecond: a late frame's longer step is not a jump.
    for (let i = 1; i < pts.length; i++) {
      const dt = Math.max(1, pts[i][3] - pts[i - 1][3]);
      steps.push([0, 1, 2].map((k) => (pts[i][k] - pts[i - 1][k]) / dt));
    }
    const len = steps.map((d) => Math.hypot(...d));
    const mean = len.reduce((a, b) => a + b, 0) / Math.max(1, len.length);
    if (mean < 1e-5) return { frames: pts.length, mean: 0, smooth: true, still: true };
    const max = Math.max(...len);
    const stalls = len.filter((l) => l < mean * 0.1).length / len.length;
    let back = 0;
    for (let i = 1; i < steps.length; i++) if (steps[i].reduce((a, x, k) => a + x * steps[i - 1][k], 0) < 0) back++;
    const turns = back / Math.max(1, steps.length - 1);
    return { frames: pts.length, mean: +(mean * 1000).toFixed(2), max: +(max * 1000).toFixed(2), stalls: +stalls.toFixed(3), turns: +turns.toFixed(3), smooth: max <= 3 * mean && stalls < 0.2 && turns < 0.05 };
  };
  let pops = 0;
  for (let i = 1; i < r.markers.length; i++) if (Math.abs(r.markers[i] - r.markers[i - 1]) > 0.3) pops++;
  const play = judge(r.play);
  // Playback: the playhead goes on at a steady rate (no hop when catching up with the others).
  play.smooth = play.still || (play.max <= 3 * play.mean && play.stalls < 0.2);
  return { cam: judge(r.cam), peer: judge(r.peer), cursor: judge(r.cursor), play, markerMax: Math.max(0, ...r.markers), pops, here: r.here };
}

const tracksOf = (v) => engineDo(v, (e) => e.liveTracks.map((t) => `${t.person}:${Math.round(t.x)},${Math.round(t.z)}`).sort().join(' '));

async function replayChecks({ host, a, b, all }) {
  for (const v of all) await syncOn(v, { on: true, camera: false });
  for (const v of all) await closePanel(v);
  await setSlice(host, 'timeline', { ...(await slice(host, 'timeline')), mode: 'all' });
  await setSlice(host, 'play', { ...(await slice(host, 'play')), playing: false });
  await sleep(1000);
  // The Match tab: the replay, playing by itself, for everyone.
  await setSlice(host, 'tab', 'match');
  await same(all, `the Match tab opened by ${host.label}`, (v) => slice(v, 'tab'));
  await same(all, 'the replay (figures)', (v) => slice(v, 'mode'));
  check('the replay is shown', (await slice(host, 'mode')) === 'team', await slice(host, 'mode'));
  const st = () => Promise.all(all.map(async (v) => [await playTime(v), (await slice(v, 'play')).playing, (await slice(v, 'timeline')).mode]));
  await sleep(3000);
  let t = await st();
  check('the replay plays by itself for everyone, at the same moment', t.every((x) => x[1] && x[2] === 'play') && Math.max(...t.map((x) => x[0])) - Math.min(...t.map((x) => x[0])) < 1.5, JSON.stringify(t));
  for (const v of all) await shot(v, 'replay');
  // Paused at an event: the same figures in the same places.
  await setSlice(a, 'play', { ...(await slice(a, 'play')), playing: false });
  await seek(a, 30);
  await sleep(2500);
  t = await st();
  check(`an event jump from ${a.label} (paused, to 30 s) reaches everyone`, t.every((x) => !x[1] && Math.abs(x[0] - 30) < 0.15), JSON.stringify(t));
  await same(all, 'the figures at that moment', tracksOf);
  check('figures are drawn', ((await tracksOf(host)) ?? '').length > 0);
  // Following a unit: it is the host's camera's (S5) - a member who follows the host's camera follows it too, on its
  // own engine; the others' cameras stay their own.
  const first = await engineDo(host, (e) => e.liveTracks[0]?.person ?? null);
  for (const v of all) if (v !== host) await syncOn(v, { on: true, camera: false });
  await S(host, (p) => window.__heat3dSession.replay.getState().toggleFollow(p, null), first);
  await sleep(2500);
  check("the host's unit follow moves no member's camera that does not follow the host", (await followOf(b)) === null, await followOf(b));
  for (const v of all) if (v !== host) await syncOn(v, { on: true, camera: true });
  await same(all, `the unit followed by ${host.label}`, followOf);
  check('every member following the host follows the same unit', (await followOf(b)) !== null, await followOf(b));
  await setSlice(host, 'play', { ...(await slice(host, 'play')), playing: true });
  await sleep(2500);
  const unitAt = await engineDo(host, (e, p) => e.liveTracks.find((x) => x.person === p) ?? null, first);
  for (const v of all.filter((x) => x !== host)) {
    const pv = await pose(v);
    const u = await engineDo(v, (e, p) => e.liveTracks.find((x) => x.person === p) ?? null, first);
    check(`${v.label}'s camera is on the followed unit`, !!u && !!pv && Math.hypot(pv.position.x - u.x, pv.position.z - u.z) < 400, `${JSON.stringify(pv?.position)} unit ${JSON.stringify(u)} host's ${JSON.stringify(unitAt)}`);
  }
  await shot(b, 'replay-follow');
  // Both following the moving unit while it plays: the host's camera as each member shows it (its frustum, and
  // the camera of a member who follows the host's) moves smoothly - no steps, no shaking back and forth.
  for (const camera of [false, true]) {
    for (const v of all) if (v !== host) await syncOn(v, { on: true, camera });
    await sleep(1500);
    for (const v of all.filter((x) => x !== host)) {
      // Once its camera has come to follow the unit (the start of a follow flies there: a move, not a shake).
      await until(v, (id) => {
        const c = window.__heat3dSession.client.engine.cameraPose().position;
        const p = window.__heat3dSession.shownPose(id)?.position;
        return !!p && Math.hypot(c.x - p.x, c.y - p.y, c.z - p.z) < 5;
      }, host.me, 10_000);
      const m = await motionOf(v, host.me);
      for (const [what, s] of [[`${host.label}'s camera shown`, m.peer], [`its own camera${camera ? ' (moving with the host)' : ''}`, m.cam], ['the playback', m.play]]) {
        check(`${v.label}: ${what} moves smoothly while both follow the moving unit${camera ? ', full sync' : ''}`, s.smooth, JSON.stringify(s));
      }
      // Everyone at the same place: the others' camera markers are not drawn there (nor flicker in and out),
      // and the line at the corner says who is here.
      check(`${v.label}: no camera marker of the others flickers through its view${camera ? ', full sync' : ''}`, m.markerMax <= 0.05 && m.pops === 0, `most opaque ${m.markerMax}, pops ${m.pops}`);
      check(`${v.label}: "here with you" names ${host.name}${camera ? ', full sync' : ''}`, m.here.includes(host.name), m.here);
    }
  }
  for (const v of all) if (v !== host) await syncOn(v, { camera: false });
  await S(host, () => window.__heat3dSession.replay.getState().stopFollow());
  await sleep(1500);
  check('nobody follows any more', (await followOf(host)) === null && (await followOf(b)) === null, `${await followOf(host)} ${await followOf(b)}`);
  await setSlice(host, 'play', { ...(await slice(host, 'play')), playing: false });
}

// ---------------------------------------------------------------- heat kinds, time, direction: the same picture

/**
 * The browsers' pictures: the app draws on its native viewport, which the page's capture does not read (it
 * returns the same frame whatever is shown), so the app's own picture is judged from its screenshots.
 */
async function pictures(views) {
  const out = [];
  for (const v of views.filter((x) => !x.app)) out.push({ v, p: await picture(v).catch(() => null) });
  return out.filter((x) => x.p);
}
async function samePicture(views, label) {
  await sleep(3500);
  const pics = await pictures(views);
  const ps = pics.map((x) => x.p);
  const lit = ps.every((p) => p.lit > 0.002);
  const close = ps.length >= 2 && ps.every((p) => Math.abs(p.lit - ps[0].lit) < 0.05 && Math.abs(p.r - ps[0].r) < 8);
  check(`${label}: drawn (lit) for ${pics.map((x) => x.v.label).join(', ')}`, ps.length >= 2 && lit, JSON.stringify(pics.map((x) => [x.v.label, x.p])));
  // (Failing, what each one's heat exposure and camera say.)
  const why = close ? [] : await Promise.all(pics.map((x) => S(x.v, () => {
    const h = window.__heat3dSession;
    const st = h.viewer.getState();
    return { sat: st.heat.saturation, follow: st.heat.followExposure, locked: st.heat.exposureLocked, peer: h.store.getState().followPeer, unit: h.replay.getState().follow, moved: h.client.engine.camera.moved, mode: st.mode };
  }).catch(() => null)));
  check(`${label}: the same picture for ${pics.map((x) => x.v.label).join(', ')}`, close, JSON.stringify(pics.map((x) => [x.v.label, x.p])) + JSON.stringify(why));
  for (const v of views) await shot(v, label.replace(/[^a-z0-9]+/gi, '-').toLowerCase());
  return ps;
}

async function heatKindChecks({ host, a, b, all }) {
  for (const v of all) await syncOn(v, { on: true, camera: false });
  for (const v of all) await closePanel(v);
  await setSlice(host, 'tab', 'heat');
  await setSlice(host, 'timeline', { ...(await slice(host, 'timeline')), mode: 'all' });
  await sleep(1500);
  await engineDo(host, (e) => e.frameDataset?.(true));
  await sleep(1500);
  const p = await pose(host);
  for (const v of all) if (v !== host) await engineDo(v, (e, p) => e.setCameraPose(p.position, p.forward), p);
  const who = [host, a, b];
  let i = 0;
  for (const mode of ['heat-teams', 'heat-difference']) {
    await setSlice(host, 'mode', mode);
    await patchSlice(host, 'heat', { display: 'sprites' });
    const spots = await samePicture(all, `${mode} spots`);
    for (const display of ['surface', 'volume', 'bars']) {
      const by = who[i++ % 3];
      await setSlice(by, 'mode', mode);
      await patchSlice(by, 'heat', { display });
      await same(all, `${mode} as ${display} from ${by.label}`, (v) => Promise.all([slice(v, 'mode'), slice(v, 'heat').then((h) => h.display)]));
      // Its field is built over some frames (the spots stay until it is shown): up to 20 s for a clear change.
      const differs = (p) => !!spots[0] && !!p && (Math.abs(spots[0].lit - p.lit) > 0.02 || Math.abs(spots[0].r - p.r) > 3);
      let firstPic = null;
      for (let k = 0; k < 12 && !differs(firstPic); k++) {
        await sleep(1500);
        firstPic = (await pictures([a, b]))[0]?.p ?? null;
      }
      const shown = await samePicture(all, `${mode} ${display}`);
      check(`${mode} ${display}: drawn differently from the spots (the display took)`, differs(shown[0]), `${JSON.stringify(spots[0])} vs ${JSON.stringify(shown[0])}`);
      if (display === 'bars') {
        // The bars' shape and height from another member: everyone's bars the same.
        const other = who[i % 3];
        await patchSlice(other, 'heat', { barStyle: 'columns', barHeight: 1.6 });
        await same(all, `${mode} bars as columns from ${other.label}`, (v) => slice(v, 'heat').then((h) => [h.barStyle, h.barHeight]));
        await sleep(1500);
        await samePicture(all, `${mode} columns`);
        await patchSlice(other, 'heat', { barStyle: 'peaks', barHeight: 1 });
      }
    }
  }
  await patchSlice(host, 'heat', { display: 'sprites' });
  await setSlice(host, 'mode', 'heat-simple');
  // Directional heat: a 90° wedge.
  await patchSlice(a, 'heat', { wedgeOpening: 90 });
  await same(all, `directional heat (90°) from ${a.label}`, (v) => slice(v, 'heat').then((h) => h.wedgeOpening));
  await samePicture(all, 'directional heat');
  await patchSlice(a, 'heat', { wedgeOpening: 360 });
  // Time mode: a 30 s window, paused at 40 s.
  const whole = (await pictures([b]))[0]?.p;
  await setSlice(b, 'timeline', { ...(await slice(b, 'timeline')), mode: 'play', window: 'fixed', windowSeconds: 30 });
  await seek(b, 40);
  await setSlice(b, 'play', { ...(await slice(b, 'play')), playing: false });
  await same(all, `the time window from ${b.label}`, (v) => slice(v, 'timeline').then((x) => [x.mode, x.window, x.windowSeconds]));
  await same(all, 'its moment', (v) => playTime(v).then((x) => Math.round(x * 10) / 10));
  const win = await samePicture(all, 'time window');
  check('the time window shows less than the whole match', !!whole && win.length > 0 && win[0].lit < whole.lit, `${JSON.stringify(whole)} vs ${JSON.stringify(win[0])}`);
  await setSlice(host, 'timeline', { ...(await slice(host, 'timeline')), mode: 'all', window: 'cumulative' });
  await sleep(1500);
}

// ---------------------------------------------------------------- parallel views and the cut, insights, the caster

async function viewChecks({ host, a, b, all }) {
  const members = all.filter((v) => v !== host);
  await setSlice(host, 'tab', 'heat');
  // The heat as spots (a cut through bars leaves little of them to see).
  await patchSlice(host, 'heat', { display: 'sprites' });
  for (const v of members) await syncOn(v, { on: true, camera: true });
  for (const v of all) await closePanel(v);
  await sleep(1500);
  for (const preset of ['Top', 'Iso NE']) {
    await engineDo(host, (e, n) => e.applyPreset(n), preset);
    await sleep(2500);
    const hp = await pose(host);
    const hh = await engineDo(host, (e) => [e.camera.projection, Math.round(e.camera.orthoHeight)]);
    for (const v of members) {
      const vp = await pose(v);
      const vh = await engineDo(v, (e) => [e.camera.projection, Math.round(e.camera.orthoHeight)]);
      check(`full sync: ${v.label} sees ${host.label}'s ${preset} view (parallel, same place and zoom)`, vh[0] === 'orthographic' && near(vp.position, hp.position, 5) && Math.abs(vh[1] - hh[1]) <= Math.max(2, hh[1] * 0.03), `${JSON.stringify(vh)} ${JSON.stringify(vp.position)} vs ${JSON.stringify(hh)} ${JSON.stringify(hp.position)}`);
    }
    await samePicture(all.filter((v) => !v.app || v === host), `${preset} view`);
  }
  // The depth cut of the parallel view.
  await setSlice(host, 'cut', { depth: 60, slab: 15 });
  await same(all, `the cut from ${host.label}`, (v) => slice(v, 'cut').then((c) => [c.depth, c.slab]));
  await samePicture(all.filter((v) => !v.app || v === host), 'cut view');
  await setSlice(host, 'cut', { depth: 0, slab: 0 });
  await engineDo(host, (e) => e.applyPreset('Perspective'));
  await sleep(2500);
  for (const v of members) check(`${v.label} is back in perspective with ${host.label}`, (await engineDo(v, (e) => e.camera.projection)) === 'perspective');
  for (const v of members) await syncOn(v, { camera: false });
}

async function insightChecks({ host, all }) {
  const members = all.filter((v) => v !== host);
  for (const v of members) await syncOn(v, { on: true, camera: true });
  for (const v of all) await closePanel(v);
  await setSlice(host, 'tab', 'heat');
  await setSlice(host, 'mode', 'heat-simple');
  await sleep(1500);
  // The Insights section, opened as a user does; its findings counted by themselves.
  const head = host.page.getByRole('button', { name: 'Insights', exact: true }).first();
  if (await head.isVisible().catch(() => false)) await head.click();
  const found = await until(host, () => document.querySelectorAll('.ins li.ins-item > .ins-head').length > 0, null, 90_000);
  check(`${host.label} gets findings in Insights`, found, await host.page.locator('.ins').first().innerText().catch(() => 'no panel'));
  if (!found) return;
  // The first finding with a place (a match's story may have none to outline).
  let outlined = false;
  const rows = host.page.locator('.ins li.ins-item > .ins-head');
  for (let i = 0; i < Math.min(8, await rows.count()) && !outlined; i++) {
    await rows.nth(i).click();
    outlined = await until(host, () => !!window.__heat3dSession.highlight.getState().place, null, 6000);
  }
  check(`${host.label} picks a finding: its place is outlined`, outlined);
  const want = await S(host, () => ({ id: window.__heat3dSession.highlight.getState().id, n: window.__heat3dSession.highlight.getState().place?.points.length ?? 0 }));
  for (const v of members) check(`${v.label} sees the same finding outlined, with its ${want.n} marks`, await until(v, (w) => window.__heat3dSession.highlight.getState().id === w.id && (window.__heat3dSession.highlight.getState().place?.points.length ?? -1) === w.n && !!window.__heat3dSession.highlight.getState().lines, want, 15_000), JSON.stringify(await S(v, () => ({ id: window.__heat3dSession.highlight.getState().id, n: window.__heat3dSession.highlight.getState().place?.points.length }))));
  await same(all, 'the filters of the finding', (v) => slice(v, 'filters').then((f) => JSON.stringify(f.filters)));
  for (const v of all) await shot(v, 'insight');
  // The caster: a moment filmed, the same subtitle for everyone.
  // The caster works on one match: the first picked (as in the Match list; it reaches everyone), then its tab.
  const match = await S(host, () => window.__heat3dSession.viewer.getState().dataset?.sessionLabels?.[0] ?? null);
  await patchSlice(host, 'figures', { match });
  await same(all, 'one match picked', (v) => slice(v, 'figures').then((f) => f.match));
  // With the app in the session the caster is checked by `casterChecks` with DevTools let go from the app: while
  // DevTools is attached, the app's WebView2 grows by gigabytes as soon as it films (not without it).
  const filmer = host;
  const watchers = all.filter((v) => v !== filmer);
  const caster = filmer.page.getByText('Caster', { exact: true }).first();
  if (!all.some((v) => v.app) && (await caster.isVisible().catch(() => false))) await caster.click();
  const moments = !all.some((v) => v.app) && (await until(filmer, () => document.querySelectorAll('ol.ins-moments .ins-head').length > 0, null, 30_000));
  if (!all.some((v) => v.app)) check(`${filmer.label} gets the caster's moments`, moments);
  if (moments) {
    await filmer.page.locator('ol.ins-moments .ins-head').first().click();
    const films = await until(filmer, () => !!window.__heat3dSession.cinema.getState().moment, null, 15_000);
    check(`${filmer.label}'s caster films the moment`, films, JSON.stringify(await S(filmer, () => ({ on: window.__heat3dSession.cinema.getState().on, mode: window.__heat3dSession.viewer.getState().mode, ev: window.__heat3dSession.client.view.events.slice(-6) }))));
    // Kept paused: the app's WebView2 grows while it plays the replay with DevTools attached (see the top).
    const answers = await Promise.race([
      (async () => {
        await S(filmer, () => window.__heat3dSession.cinema.getState().set({ pendingPlay: false }));
        await setSlice(filmer, 'play', { ...(await slice(filmer, 'play')), playing: false });
        return true;
      })(),
      sleep(20_000).then(() => false),
    ]);
    check(`${filmer.label}'s page answers while its caster films`, answers);
    if (!answers) return;
    const m = await S(filmer, () => window.__heat3dSession.cinema.getState().moment?.id);
    const line = (v) => S(v, () => document.querySelector('.cast-sub-line')?.textContent ?? '');
    const got = await Promise.all(watchers.map((v) => until(v, (m) => window.__heat3dSession.cinema.getState().moment?.id === m && !!document.querySelector('.cast-sub-line'), m, 15_000)));
    for (const [k, v] of watchers.entries()) check(`${v.label} sees the caster's moment and its subtitle`, got[k], `${await S(v, () => window.__heat3dSession.cinema.getState().moment?.id)} vs ${m}; "${await line(v)}"`);
    const lines = await Promise.all(all.map(line));
    check('the subtitle reads the same for everyone', lines.every((x) => x && x === lines[0]), JSON.stringify(lines));
    for (const v of all) await shot(v, 'caster');
    // Out of the replay: the caster stops as it does for a user (its camera's field of view given back).
    await setSlice(host, 'mode', 'heat-simple');
    await until(filmer, () => !window.__heat3dSession.cinema.getState().moment, null, 5000);
    await same(all, 'the caster stopped', (v) => S(v, () => window.__heat3dSession.cinema.getState().moment?.id ?? null));
  }
  await patchSlice(host, 'figures', { match: null });
  await S(host, () => window.__heat3dSession.highlight.getState().set({ id: null, lines: null, place: null }));
  await same(all, 'the finding closed', (v) => S(v, () => window.__heat3dSession.highlight.getState().id));
  for (const v of members) await syncOn(v, { camera: false });
  await setSlice(host, 'mode', 'heat-simple');
  await setSlice(host, 'tab', 'heat');
}

// ---------------------------------------------------------------- many members

/** `n` more browser members by the invite link, in one browser (a context each, the graphics card), then gone again. */
async function crowdChecks({ host, all }, _first, n) {
  // A link for all of them: the panel's "Uses" box, then "Make an invite link".
  await openPanel(host);
  const old = await host.page.locator('[data-testid="invite-link"] input').inputValue().catch(() => '');
  await host.page.getByLabel('Uses', { exact: true }).fill(String(n));
  await clickText(host, 'Make an invite link');
  const fresh = await until(host, (old) => /#invite=[0-9a-f]{32,}/.test(document.querySelector('[data-testid="invite-link"] input')?.value ?? '') && document.querySelector('[data-testid="invite-link"] input').value !== old, old, 15_000);
  check(`the host makes one invite link for ${n} people`, fresh);
  const link = await host.page.locator('[data-testid="invite-link"] input').inputValue();
  await closePanel(host);
  const browser = await chromium.launch({
    headless: !HEADED,
    args: [...(SWIFTSHADER ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--enable-gpu']), '--ignore-gpu-blocklist', '--renderer-process-limit=2', '--num-raster-threads=2'],
  });
  chromes.push(browser);
  const crowd = [];
  for (let i = 0; i < n; i++) {
    const ctx = await browser.newContext({ viewport: { width: 900, height: 600 }, ignoreHTTPSErrors: true });
    const page = await ctx.newPage();
    const v = { label: `c${i + 1}`, page, ctx, name: `Crowd${i + 1}` };
    watch(v);
    await page.goto(await viaNet(link), { waitUntil: 'commit', timeout: 120_000 });
    await page.waitForFunction(() => !!window.__heat3dSession?.client?.engine, null, { timeout: 300_000 });
    await page.fill('.session-join input[autocomplete="nickname"]', v.name).catch(() => {});
    await page.locator('.session-join button[type="submit"]').click();
    crowd.push(v);
    await mem(`crowd ${i + 1}`);
  }
  for (const v of crowd) check(`${v.name} joins by the invite link`, await until(v, () => window.__heat3dSession.store.getState().state === 'joined', null, 40_000));
  const everyone = [...all, ...crowd];
  const total = everyone.length;
  for (const v of everyone) v.me = (await ss(v)).me;
  check(`the roster shows all ${total} for everyone`, (await Promise.all(everyone.map((v) => until(v, (n) => window.__heat3dSession.store.getState().members.filter((m) => m.connected).length === n, total, 20_000)))).every(Boolean), JSON.stringify(await Promise.all(everyone.map((v) => ss(v).then((s) => s.members.filter((m) => m.connected).length)))));
  await shot(host, 'crowd-roster');
  for (const v of crowd) {
    if (await until(v, () => !!document.querySelector('[data-testid="room-member-ask"]'), null, 30_000)) await v.page.getByTestId('room-member-yes').click().catch(() => undefined);
  }
  for (const v of crowd) check(`${v.name} gets the host's data and map`, await until(v, () => {
    const st = window.__heat3dSession.room.useMemberRoom.getState().status;
    const needs = window.__heat3dSession.room.useRoom.getState().doc.needs;
    return needs.length >= 2 && needs.every((x) => st[x.id] === 'have') && !!window.__heat3dSession.client.view.stateExtra().data;
  }, null, 90_000), JSON.stringify(await roomStatus(v)));
  for (const v of everyone) await syncOn(v, { on: true, camera: false });
  await sleep(2000);
  const last = crowd[crowd.length - 1];
  await setSlice(last, 'mode', 'heat-teams');
  await same(everyone, `a mode from ${last.label} with ${total} in the session`, (v) => slice(v, 'mode'));
  await setSlice(host, 'mode', 'heat-simple');
  await same(everyone, `a mode from the host with ${total}`, (v) => slice(v, 'mode'));
  await setSlice(crowd[0], 'timeline', { ...(await slice(crowd[0], 'timeline')), mode: 'play' });
  await seek(crowd[0], 10);
  await setSlice(crowd[0], 'play', { playing: true, speed: 4, reverse: false, n: 1 });
  await sleep(3500);
  const t = await Promise.all(everyone.map(playTime));
  check(`playing with ${total}: everyone at the same moment (within 1.5 s at speed 4)`, Math.max(...t) - Math.min(...t) < 1.5, t.map((x) => x.toFixed(2)).join(' '));
  await setSlice(crowd[0], 'play', { ...(await slice(crowd[0], 'play')), playing: false });
  await setSlice(host, 'timeline', { ...(await slice(host, 'timeline')), mode: 'all' });
  // Marks need the drawing role at least (a viewer's are refused): the two first members get it, as in the roles checks.
  await elevate({ host, a: all[1], b: all[2] });
  for (const v of everyone) await S(v, (txt) => window.__heat3dSession.marks.getState().addPin({ x: Math.random() * 50, y: 0, z: 2 }, txt, txt, window.__heat3dSession.browserKey()), `${v.label}-crowd`);
  await same(everyone, `marks from all ${total}`, pins);
  check(`every one of the ${total} marks reaches everyone`, (await pins(host)).split(',').filter((x) => /-crowd$/.test(x)).length === total, await pins(host));
  await elevate({ host, a: crowd[1], b: crowd[2] });
  await setSlice(host, 'tab', 'plan');
  await sleep(1500);
  await S(crowd[2], () => {
    const s = window.__heat3dSession.plan.getState();
    s.setTool('place');
    s.click({ x: 12, y: 0, z: 12 }, null);
  });
  await same(everyone, `a figure on the board from ${crowd[2].label}`, figuresOf);
  await shot(crowd[3] ?? last, 'crowd-board');
  await S(host, () => window.__heat3dSession.plan.getState().clear());
  await setSlice(host, 'tab', 'heat');
  await S(host, () => window.__heat3dSession.marks.getState().removeWhere(() => true));
  await sleep(1000);
  for (const v of crowd) await v.ctx.close().catch(() => undefined);
  await browser.close().catch(() => undefined);
  check(`the roster is back to ${all.length} when they leave`, await until(host, (n) => window.__heat3dSession.store.getState().members.filter((m) => m.connected).length === n, all.length, 30_000), String((await ss(host)).members.filter((m) => m.connected).length));
}

/** The race replay played together: the same demo laps on every viewer, one clock for everyone. */
async function racePlayChecks({ host, all }) {
  // The same laps (the same ids) on every viewer, as when everyone opens the same files.
  for (const v of all) await S(v, () => window.__heat3dSession.raceDemo(1));
  check('every viewer has the demo laps', await Promise.all(all.map((v) => until(v, () => window.__heat3dSession.race.getState().laps.length >= 3, null, 20_000))).then((x) => x.every(Boolean)));
  await setSlice(host, 'tab', 'race');
  await same(all, 'the race tab', (v) => slice(v, 'tab'));
  await S(host, () => {
    const h = window.__heat3dSession;
    h.raceClock.set(5);
    h.race.getState().patchReplay({ playing: true, speed: 2 });
  });
  await same(all, `the race replay played by ${host.label}`, (v) => slice(v, 'raceplay').then((x) => x?.playing && x.speed));
  await sleep(2500);
  const { runs, motion, gap } = await playMotion(all, 5000, 'race');
  console.log(`  race playback (${IMPAIR || 'no impairment'}): ${JSON.stringify(motion.map((m, i) => ({ who: all[i].label, hopMs: m.hopMs, p99: m.p99, frames: m.frames, apartMs: gap[i] })))}`);
  check('the race replay plays on one clock: everyone within a frame (17 ms)', gap.every((d) => Math.abs(d) <= 17), JSON.stringify(gap));
  check('the race replay moves evenly for everyone (no hop over 25 ms of the clock)', motion.every((m) => m.hopMs <= 25 && m.frames > 30), JSON.stringify(motion.map(({ line, ...m }) => m)));
  if (gap.some((d) => Math.abs(d) > 17) || motion.some((m) => m.hopMs > 25)) for (let i = 0; i < all.length; i++) console.log(`    ${all[i].label} plays: ${JSON.stringify(playState(runs[i]))}`);
  // A seek while it plays reaches everyone on the new line.
  await S(host, () => window.__heat3dSession.raceClock.set(20));
  await sleep(1500);
  const again = await playMotion(all, 2000, 'race');
  check('a seek of the race replay while it plays: everyone on the new line', again.gap.every((d) => Math.abs(d) <= 17) && again.runs.every((r) => r.rows.length && r.rows[0][1] >= 20), JSON.stringify({ gap: again.gap, at: again.runs.map((r) => r.rows[0]?.[1]) }));
  await S(host, () => window.__heat3dSession.race.getState().patchReplay({ playing: false }));
  await same(all, 'the race replay paused', (v) => slice(v, 'raceplay').then((x) => x?.playing));
  await setSlice(host, 'tab', 'heat');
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
  ['tactics', tacticsChecks],
  ['raceplay', racePlayChecks],
  ['replay', replayChecks],
  ['heatkinds', heatKindChecks],
  ['views', viewChecks],
  ['insights', insightChecks],
  ['caster', casterChecks],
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

/**
 * The caster with the app in the session, DevTools let go from the app (`caster`, `--only casterfreeze`): a
 * browser films a moment; the app (host or member) takes it in. While DevTools is attached the app's WebView2
 * grows by gigabytes as soon as it films; without, it must stay in the session, keep its memory, and answer with
 * the same moment and subtitle when DevTools comes back.
 */
async function casterChecks({ host, all }) {
  const app = all.find((v) => v.app);
  if (!app) return;
  const filmer = all.find((v) => !v.app);
  const browsers = all.filter((v) => !v.app);
  for (const v of all) if (v !== host) await syncOn(v, { on: true, camera: true });
  for (const v of all) await closePanel(v);
  await setSlice(host, 'tab', 'heat');
  const match = await S(host, () => window.__heat3dSession.viewer.getState().dataset?.sessionLabels?.[0] ?? null);
  await patchSlice(host, 'figures', { match });
  await same(all, 'one match picked for the caster', (v) => slice(v, 'figures').then((f) => f.match));
  const before = await readMem();
  memLimitOff = true;
  await app.browser.close().catch(() => undefined);
  // The Insights section opened (unless it is open already: its head closes it again), then its Caster tab.
  const tab = filmer.page.getByText('Caster', { exact: true }).first();
  const fhead = filmer.page.getByRole('button', { name: 'Insights', exact: true }).first();
  if (!(await tab.isVisible().catch(() => false)) && (await fhead.isVisible().catch(() => false))) await fhead.click();
  await tab.click({ timeout: 10_000 }).catch(() => undefined);
  const moments = await until(filmer, () => document.querySelectorAll('ol.ins-moments .ins-head').length > 0, null, 60_000);
  check(`${filmer.label} gets the caster's moments`, moments);
  if (moments) await filmer.page.locator('ol.ins-moments .ins-head').first().click();
  check(`${filmer.label}'s caster films the moment`, await until(filmer, () => !!window.__heat3dSession.cinema.getState().moment, null, 15_000));
  const m = await S(filmer, () => window.__heat3dSession.cinema.getState().moment?.id ?? null);
  const watcher = browsers.find((v) => v !== filmer) ?? filmer;
  const appOn = () => S(watcher, (id) => window.__heat3dSession.store.getState().members.find((x) => x.id === id)?.connected ?? false, app.me);
  const mems = [];
  let connected = true;
  for (let i = 0; i < 6; i++) {
    await sleep(5000);
    connected &&= await appOn();
    const r = await readMem();
    mems.push(r?.[1] ?? -1);
    console.log(`  app detached ${(i + 1) * 5}s: app ${r?.[1]} MB (largest ${r?.[3]}), in the session ${connected}`);
  }
  check(`without DevTools the app (${app.label}) stays in the session while the caster films`, connected);
  check('without DevTools the app keeps its memory (grows less than 1.5 GB in 30 s)', mems.at(-1) - (before?.[1] ?? mems[0]) < 1500, `${before?.[1]} -> ${mems.join(' ')}`);
  const line = (v) => S(v, () => document.querySelector('.cast-sub-line')?.textContent ?? '');
  for (const v of browsers.filter((x) => x !== filmer)) check(`${v.label} sees the caster's moment and its subtitle`, await until(v, (m) => window.__heat3dSession.cinema.getState().moment?.id === m && !!document.querySelector('.cast-sub-line'), m, 10_000));
  // DevTools back on the app: the same moment and subtitle there?
  let answer = null;
  // Attached again (a fresh connection each try until the page answers).
  for (let i = 0; i < 6 && !Array.isArray(answer); i++) {
    try {
      const b = await chromium.connectOverCDP(`http://127.0.0.1:${app.cdp}`);
      let page = null;
      for (let k = 0; k < 50 && !page; k++) {
        page = b.contexts().flatMap((c) => c.pages()).find((p) => /^http:\/\/127\.0\.0\.1:\d+\/(\?.*)?$/.test(p.url())) ?? null;
        if (!page) await sleep(200);
      }
      answer = page ? await Promise.race([page.evaluate(() => [window.__heat3dSession.cinema.getState().moment?.id ?? null, document.querySelector('.cast-sub-line')?.textContent ?? '']), sleep(15_000).then(() => 'no answer')]) : 'no page';
      if (Array.isArray(answer)) {
        app.browser = b;
        app.page = page;
        watch(app);
        started.push(() => b.close().catch(() => {}));
      } else await b.close().catch(() => {});
    } catch (e) {
      answer = String(e).slice(0, 200);
      await sleep(1000);
    }
  }
  console.log(`  the app attached again: ${JSON.stringify(answer)}`);
  const fl = await line(filmer);
  // The caster stopped at once (attached again, the app would grow while it films), from the browser that filmed.
  for (const v of browsers) await shot(v, 'caster-app');
  // Out of the replay: the caster stops as it does for a user (its camera's field of view given back).
  await setSlice(filmer, 'mode', 'heat-simple');
  await until(filmer, () => !window.__heat3dSession.cinema.getState().moment, null, 5000);
  await patchSlice(filmer, 'figures', { match: null });
  await same(browsers, 'the caster stopped', (v) => S(v, () => window.__heat3dSession.cinema.getState().moment?.id ?? null));
  memLimitOff = false;
  check(`the app (${app.label}) answers when DevTools comes back, on the same moment with the same subtitle`, Array.isArray(answer) && answer[0] === m && answer[1] === fl && !!fl, `${JSON.stringify(answer)} vs ${m} "${fl}"`);
  for (const v of all) if (v !== host) await syncOn(v, { camera: false });
}

async function sections(roles) {
  const only = arg('only', '');
  if (only === 'plantiming') return planTiming(roles);
  if (only === 'appleak') return appLeak(roles);
  if (only === 'casterfreeze') return casterChecks(roles);
  // `--repeat N`: the sections over again in the same session (a check that fails now and then).
  for (let r = 0; r < Number(arg('repeat', 1)); r++) {
    for (const [name, run] of SECTIONS) {
      if (only && !only.split(',').includes(name)) continue;
      memStep = name;
      await run(roles);
      await mem(name);
    }
  }
}

async function caseARest({ app, m1, m2, all, link }) {
  app.app = true;
  const roles = { host: app, a: m1, b: m2, all };
  await sections(roles);
  // The app host's own: video for a member, Paint and Cloud on its native viewport.
  const crowd = (r) => crowdChecks(r, link, Number(arg('crowd', 4)));
  for (const [name, run] of [['video', videoChecks], ['heatmodes', heatModeChecks], ['crowd', crowd]]) {
    const only = arg('only', '');
    if (only && !only.split(',').includes(name)) continue;
    memStep = name;
    await run(roles);
    await mem(name);
  }
}

// ---------------------------------------------------------------- video, heat as Paint / Cloud (the app hosts)

async function videoChecks({ host, b }) {
  // A member asks for its view as video, drawn by the app host's native viewport: first a view of
  // its own (not following anyone, its camera its own).
  const cameraSync = await S(b, () => window.__heat3dSession.store.getState().sync.camera);
  await S(b, () => window.__heat3dSession.client.followMember(null));
  await syncOn(b, { camera: false });
  await openPanel(b);
  const startBtn = b.page.getByRole('button', { name: 'Watch as video' });
  const can = await startBtn.isEnabled({ timeout: 10_000 }).catch(() => false);
  const why = await S(b, async () => {
    const r = await fetch(`${location.origin}/__heat3d/video/info`, { method: 'POST', headers: { Authorization: `Bearer ${window.__heat3dSession.client.token()}` }, body: '' });
    return `${r.status} ${(await r.text()).slice(0, 300)}`;
  }).catch((e) => String(e));
  const backend = await engineDo(host, (e) => e.live?.backend);
  check(`${b.label} may ask the app host for its view as video`, can, `info ${why}; the app draws with ${backend}`);
  if (!can) return syncOn(b, { camera: cameraSync });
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
    const before = await videoPixels(b);
    // Its camera moves the app's drawing of it.
    await engineDo(b, (e) => e.setCameraPose({ x: 200, y: 300, z: 200 }, { x: -0.5, y: -0.7, z: -0.5 }));
    await sleep(3000);
    const t1 = await S(b, () => [...document.querySelectorAll('video')].find((x) => x.videoWidth > 0).currentTime);
    check('the video keeps playing while the member moves its camera', t1 > t0 + 1, `${t0} -> ${t1}`);
    const moved = pixelDiff(before, await videoPixels(b));
    check(`the picture follows ${b.label}'s own camera (the app draws it from there)`, moved > 2, `mean change ${moved.toFixed(2)}/255`);
    // The other way: following the host, the member gets the host's view (one shared stream)
    // and the app's camera moves the member's picture.
    await S(b, (id) => window.__heat3dSession.client.followMember(id), host.me);
    const shared = await until(b, () => window.__heat3dVideo?.store.getState().shared === true && window.__heat3dVideo.store.getState().state === 'on', null, 20_000);
    const vs = await S(b, () => { const s = window.__heat3dVideo?.store.getState(); return s && { state: s.state, shared: s.shared, reason: s.reason }; });
    check(`following ${host.label}, ${b.label} watches the host's view as video`, shared, JSON.stringify(vs));
    if (shared) {
      await sleep(2500);
      const a0 = await videoPixels(b);
      await engineDo(host, (e) => e.setCameraPose({ x: -250, y: 260, z: 180 }, { x: 0.6, y: -0.6, z: -0.5 }));
      await sleep(3000);
      const hostMoved = pixelDiff(a0, await videoPixels(b));
      check(`${host.label}'s camera moves the picture ${b.label} watches`, hostMoved > 2, `mean change ${hostMoved.toFixed(2)}/255`);
      await shot(b, 'video-following');
      // Its own camera input frees it (S5): a drag on the picture, by hand - its own view as video from there.
      const vb = await b.page.locator('canvas').first().boundingBox();
      await b.page.mouse.move(vb.x + vb.width / 2, vb.y + vb.height / 2);
      await b.page.mouse.down({ button: 'right' });
      for (let i = 1; i <= 8; i++) await b.page.mouse.move(vb.x + vb.width / 2 - i * 14, vb.y + vb.height / 2 + i * 3);
      await b.page.mouse.up({ button: 'right' });
      const own = await until(b, () => window.__heat3dSession.store.getState().followPeer === null && window.__heat3dVideo.store.getState().shared === false && window.__heat3dVideo.store.getState().state === 'on', null, 20_000);
      check(`watching the host as video, a drag of ${b.label}'s frees its camera: its own view as video`, own, JSON.stringify(await S(b, () => ({ state: window.__heat3dVideo.store.getState().state, peer: window.__heat3dSession.store.getState().followPeer }))));
      if (own) {
        await sleep(2000);
        const l0 = await videoPixels(b);
        await engineDo(b, (e) => e.setCameraPose(null, { x: 0.8, y: -0.4, z: -0.45 }));
        await sleep(2500);
        const looked = pixelDiff(l0, await videoPixels(b));
        check(`its picture turns with ${b.label}'s camera`, looked > 2, `mean change ${looked.toFixed(2)}/255`);
        await shot(b, 'video-looking-around');
      }
      // Its own figure detail distance goes with its camera: the app builds its figures with it (not the host's).
      await S(b, () => window.__heat3dSession.detailDistance.getState().set(3.5));
      const sent = await until(host, () => (window.__heat3dSession.client.engine.renderer?.memberCameras?.() ?? []).some((c) => c.detail === 3.5), null, 15_000);
      check(`${b.label}'s own figure detail distance reaches the app with its camera`, sent, JSON.stringify(await engineDo(host, (e) => (e.renderer?.memberCameras?.() ?? []).map((c) => c.detail))));
      await S(b, () => window.__heat3dSession.detailDistance.getState().set(2));
      await S(b, (id) => window.__heat3dSession.client.followMember(id), host.me);
      check('following the host again brings back the host\'s view', await until(b, () => window.__heat3dVideo.store.getState().shared === true && window.__heat3dVideo.store.getState().state === 'on', null, 20_000));
    }
    await S(b, () => window.__heat3dSession.client.followMember(null));
  }
  await clickText(b, 'Stop the video').catch(() => undefined);
  await sleep(1000);
  check('the video stops', await until(b, () => ![...document.querySelectorAll('video')].some((v) => v.videoWidth > 0 && !v.paused), null, 10_000));
  await syncOn(b, { camera: cameraSync });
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
  // Each member's own camera, put where the host's is below (a reloaded page moves with the host's by default).
  for (const v of [a, b]) await syncOn(v, { on: true, camera: false });
  await setSlice(host, 'tab', 'heat');
  await setSlice(host, 'mode', 'heat-simple');
  await setSlice(host, 'timeline', { ...(await slice(host, 'timeline')), mode: 'all' });
  // Everyone from the same place.
  await engineDo(host, (e) => e.frameDataset?.(true));
  await sleep(1500);
  const p = await pose(host);
  for (const v of [a, b]) await engineDo(v, (e, p) => e.setCameraPose(p.position, p.forward), p);
  for (const display of ['sprites', 'surface', 'volume', 'bars']) {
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
  const host = await browserMember('hostB', `https://127.0.0.1:${port}/`, true);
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
  // The app as a member on another PC: a levels folder of its own, without the host's maps.
  const appLevels = join(OUT, 'appB-levels');
  mkdirSync(appLevels, { recursive: true });
  // `--no-app`: a second browser in the app's place (headless: no window while someone plays a game on this PC).
  const app = NO_APP ? await browserMember('mB2', `https://127.0.0.1:${port}/#join`) : await startApp('appB', [], undefined, appLevels);
  app.name = 'Appy';
  app.app = !NO_APP;
  if (!NO_APP) await app.page.locator('.session-btn').click();
  if (!NO_APP) await app.page.locator('.session-join input').first().fill(lan);
  await app.page.fill('.session-join input[autocomplete="nickname"]', 'Appy');
  await app.page.fill('.session-join input[type="password"]', PASSWORD);
  await app.page.locator('.session-join button[type="submit"]').click();
  check("the app knocks on the server's waiting room from its panel", await until(host, () => window.__heat3dSession.store.getState().waiting.length === 1, null, 30_000), JSON.stringify(await ss(app).then((s) => [s.state, s.error])) + (app.log ?? '').slice(-300));
  await shot(app, 'knocking');
  await clickText(host, 'Let in', { exact: true });
  await S(host, () => window.__heat3dSession.store.getState().waiting.length);
  check('the host lets the app in', await until(app, () => window.__heat3dSession.store.getState().state === 'joined', null, 20_000), JSON.stringify(await ss(app).then((s) => [s.state, s.error])));
  const shown = NO_APP ? fp : await app.page.getByTestId('bridge-fingerprint').textContent({ timeout: 5000 }).catch(() => '');
  if (!NO_APP) check("the app shows the server's certificate, the same as the server's", !!fp && shown.includes(fp), `${shown} vs ${fp}`);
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
  // Choose parts: the map and its unit list, not the models and not the data.
  await host.page.getByTestId('room-host-choose').click();
  for (const k of ['model-pack', 'data']) await host.page.getByTestId(`room-part-${k}`).uncheck();
  await shot(host, 'choose-parts');
  await tickAgreement(host.page);
  await host.page.getByTestId('room-host-share-parts').click();
  await okConfirms(host);
  for (const v of [app, m]) {
    check(`Choose parts: ${v.name} is asked for the map and the unit list only`, await until(v, () => {
      const t = document.querySelector('[data-testid="room-member-ask"]')?.textContent ?? '';
      return /crossmap/.test(t) && /unit list/.test(t) && !/unit models/.test(t) && !/tanks/.test(t);
    }, null, 20_000), await memberAsk(v));
    await v.page.getByTestId('room-member-yes').click();
  }
  for (const v of [app, m]) check(`${v.name} has the map; the models and the data are still missing`, await until(v, () => {
    const r = window.__heat3dSession.room;
    const d = r.useRoom.getState().doc;
    const st = r.useMemberRoom.getState().status;
    const by = (k) => st[d.needs.find((n) => n.kind === k)?.id];
    return by('level') === 'have' && by('catalog') === 'have' && by('model-pack') === 'missing' && by('data') === 'missing';
  }, null, 60_000), JSON.stringify(await roomStatus(v)));
  // Where the units are drawn, the member is told plainly that the host's game models are not here (yet).
  for (const v of [app, m]) {
    const um = await S(v, () => window.__heat3dSession.room.unitModels()).catch((e) => ({ status: String(e) }));
    check(`${v.name}: the unit models say the host uses game models it does not have`, /host uses game models you don/.test(um.status), JSON.stringify(um));
  }
  // The rest from the panel: the models ticked in the list of what can be shared, then the data.
  await openPanel(host);
  const pack = host.page.locator('[data-testid="share-can"] li', { hasText: /model/i }).locator('input[type="checkbox"]').first();
  // The list folds under "Pick more to share".
  if (!(await pack.isVisible().catch(() => false))) await host.page.getByText(/Pick more to share/).first().click().catch(() => undefined);
  const canPick = await pack.waitFor({ state: 'visible', timeout: 5000 }).then(() => true).catch(() => false);
  if (canPick) await pack.check();
  check("the models are in the host's list of what can be shared, to tick", canPick, await listText(host, 'share-can'));
  await host.page.getByTestId('share-picked').click().catch(() => undefined);
  await okConfirms(host);
  for (const v of [app, m]) {
    check(`${v.name} is asked for the models`, await until(v, () => /unit models/.test(document.querySelector('[data-testid="room-member-ask"]')?.textContent ?? ''), null, 20_000), await memberAsk(v));
    await v.page.getByTestId('room-member-yes').click().catch(() => undefined);
  }
  await host.page.getByTestId('share-data').click().catch(() => undefined);
  await okConfirms(host);
  await closePanel(host);
  for (const v of [app, m]) {
    check(`${v.name} is asked to download the data`, await until(v, () => /tanks/.test(document.querySelector('[data-testid="room-member-ask"]')?.textContent ?? ''), null, 20_000), await memberAsk(v));
    await v.page.getByTestId('room-member-yes').click().catch(() => undefined);
  }
  for (const v of [app, m]) {
    check(`${v.name}: the host's data and map load by themselves${v === app ? ' (through the app\'s bridge)' : ''}`, await until(v, () => {
      const st = window.__heat3dSession.room.useMemberRoom.getState().status;
      const needs = window.__heat3dSession.room.useRoom.getState().doc.needs;
      return needs.length >= 2 && needs.every((n) => st[n.id] === 'have') && !!window.__heat3dSession.client.view.stateExtra().data;
    }, null, 90_000), JSON.stringify(await roomStatus(v)));
  }
  await mem('B data');
  await unitChecks(host, [app, m]);
  await sharedListChecks(host);
  await showMap(host, 'Crossmap2');
  await mapSwitchChecks(host, [app, m], 'all');
  await sections({ host, a: app, b: m, all });
  return { host, m, app, all };
}

// ---------------------------------------------------------------- run

async function finish(code) {
  clearInterval(memTimer);
  for (const f of started.reverse()) await Promise.resolve(f()).catch(() => {});
  for (const b of chromes) await b.close().catch(() => {});
  await stopStrays();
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
