/**
 * Soak run: 3DHeat used for hours the way people use it, watching for hangs, freezes, crashes and leaks
 * (user test 2026-12-12 R1: "you often have to reopen the app because it hangs, crashes or freezes").
 * Runs without anyone watching; writes a status file after every cycle and a verdict at the end.
 *
 *   node tools/soak-app.mjs [--target app|browser] [--hours 2] [--cycle-s 45] [--out DIR] [--status FILE]
 *        [--exe <target>/release/3dheat-app.exe] [--url http://127.0.0.1:5273/] [--levels DIR]
 *        [--data-list FILE] [--big-rows 2000000] [--device-loss] [--minimise] [--gpu-hog]
 *        [--session-every N] [--impair 120,40,0.03] [--seed N] [--leak-mb-h 400] [--lock]
 *
 * Each cycle does one thing a user does, then reads the page's health (`src/soak/hook.ts`):
 *   load        a file dropped on the view and loaded with the load card's Load (synthetic tracks of three
 *               sizes, or the files of `--data-list`, one path a line)
 *   level       a level of the levels folder (`--levels`, else a synthetic folder of box grids)
 *   mode        another way of showing the data (spots, difference, teams, lines, match replay)
 *   scrub       the timeline played, dragged over 30 times in 6 s, paused and played again
 *   lose        (`--device-loss`) the GPU device lost (test hook): the view must come back
 *   minimise    (`--minimise`, app, no game running) the window minimised and restored, never activated
 *               and moved off-screen first
 *   hog         (`--gpu-hog`, no game running) a second GPU-heavy program (a WebGPU compute loop in a
 *               headless browser) while the timeline plays
 *   session     (every `--session-every` cycles) tools/smoke-session-roles.mjs as a child: a host and two
 *               members over a bad line (`--impair` delay,jitter,loss); a run that does not end in 15 min
 *               counts as a hang. Needs HEAT3D_SERVE_BIN and its dev server (see that script).
 *
 * What counts:
 *   hang      the page did not answer in 15 s, or its frames stopped (the app's own watchdog may then load it
 *             again; if it is still stuck 60 s later the soak restarts the app and counts a restart)
 *   freeze    a gap of 5 s or more between two frames (a long task on the page's thread)
 *   stuck     "loading" shown for 10 min without progress, or the engine's frames standing still
 *   crash     the app ended, its page was reloaded, or a crash/freeze report appeared in its data folder
 *   leak      memory (app + WebView2, or the browser) growing faster than `--leak-mb-h` over the run's last 80 %
 *   heap      (app) the page's JavaScript heap (V8's objects, `Runtime.getHeapUsage`; not the array buffers, which
 *             `performance.memory` counts too) over `--heap-mb-max` (1500 MB) at any cycle (FB12-D1)
 *   release   a load of a quarter of the rows of the one before, or fewer, after which the memory the data holds
 *             (app: the core's datasets, `HelloReply.held_bytes`, and the page's arrays; else app + WebView2)
 *             did not fall by `--release-frac` (0.5) of what the larger load held over the idle app
 * Exit 0 when none of them happened (leak judged only on runs of 1 h or more).
 *
 * The app runs with its window hidden (`HEAT3D_HIDDEN_WINDOW`), its own data folder, DevTools attached only
 * while a cycle reads it (attached, WebView2 grows by itself). Reports are never sent (the relay's host does
 * not resolve). The browser target is headless Edge/Chromium on the real GPU against a running viewer
 * (`npm run dev`), launched with at most 2 renderer processes. Hold the GPU lock (`--lock` takes and frees it
 * through E:\projects\3DHeat-Data\work\gpu-lock.py when that exists; agent rules) for runs of an agent.
 * Windows for the app target.
 */
import { execFile, spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const flag = (name) => process.argv.includes(`--${name}`);
const TARGET = arg('target', 'app');
const HOURS = Number(arg('hours', '2'));
const CYCLE_S = Number(arg('cycle-s', '45'));
const OUT = resolve(arg('out', join(process.env.TEMP ?? '.', 'heat3d-soak')));
const STATUS = resolve(arg('status', join(OUT, 'soak-status.json')));
const cargoTarget = process.env.CARGO_TARGET_DIR ?? resolve(import.meta.dirname, '..', 'native', 'target');
const EXE = resolve(arg('exe', join(cargoTarget, 'release', '3dheat-app.exe')));
const URL_ = arg('url', 'http://127.0.0.1:5273/');
const LEVELS = arg('levels', '');
const DATA_LIST = arg('data-list', '');
const BIG_ROWS = Number(arg('big-rows', '2000000'));
const SESSION_EVERY = Number(arg('session-every', '0'));
const IMPAIR = arg('impair', '120,40,0.03');
const LEAK_MB_H = Number(arg('leak-mb-h', '400'));
// FB12-D1 (the app holds nothing data-proportional in its page): the page's JavaScript heap stays under this
// whatever was loaded (app 1500 MB; V8's heap ends at about 4 GB), and a load much smaller than the one before
// gives memory back (`--release-frac`: at least this share of what the larger load held over the idle app).
const HEAP_MB_MAX = Number(arg('heap-mb-max', TARGET === 'app' ? '1500' : '0'));
const RELEASE_FRAC = Number(arg('release-frac', '0.5'));
const RELAY_HOST = '3dheat-report-relay.joypro-report-relay.workers.dev';
const DATA = join(OUT, 'data');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => new Date().toISOString();

// ---------------------------------------------------------------- a seeded random, so a run can be repeated
let seed = Number(arg('seed', String(Date.now() % 100000)));
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = (xs) => xs[Math.floor(rand() * xs.length)];

// ---------------------------------------------------------------- status
const status = {
  started: now(),
  target: TARGET,
  seed,
  hoursPlanned: HOURS,
  hoursRun: 0,
  cycles: 0,
  actions: {},
  hangs: [],
  freezes: [],
  stuck: [],
  crashes: [],
  restarts: 0,
  errors: [],
  memory: [],
  /** Samples of the page's heap over `HEAP_MB_MAX`. */
  heapHigh: [],
  /** Loads much smaller than the one before after which memory did not fall (`RELEASE_FRAC`). */
  notReleased: [],
  frames: { p99Worst: 0, maxGapWorst: 0 },
  skipped: {},
  last: null,
  verdict: 'running',
};
const writeStatus = () => {
  status.hoursRun = Number(((Date.now() - Date.parse(status.started)) / 3.6e6).toFixed(3));
  mkdirSync(join(STATUS, '..'), { recursive: true });
  writeFileSync(STATUS, JSON.stringify(status, null, 1));
};
const log = (s) => console.log(`${now().slice(11, 19)} ${s}`);
const count = (o, k) => (o[k] = (o[k] ?? 0) + 1);

// ---------------------------------------------------------------- the page's heap, memory given back
let idleTotal = null;
let lastLoad = null;
let pendingRelease = null;
/**
 * After each cycle: the page's heap against `HEAP_MB_MAX`, and whether a load of a quarter of the rows of the
 * one before (or fewer) gave back at least `RELEASE_FRAC` of what that one held over the idle app - judged on
 * the sample after the load and the one cycle after (the page lets a dataset's columns go a few seconds late).
 */
function judgeMemory(action, memory) {
  const rows = status.last?.rows ?? 0;
  const heap = status.last?.heapMB ?? null;
  // What the data holds: the core's datasets and the page's arrays where the app says (its datasets are in
  // memory shared with the window, outside both processes' private bytes); else the processes' memory.
  const mem = { total: memory.held ?? memory.total };
  // The idle app: the least memory seen so far (a cycle without data, or with the smallest load).
  idleTotal = Math.min(idleTotal ?? Infinity, mem.total);
  if (HEAP_MB_MAX > 0 && heap !== null && heap > HEAP_MB_MAX) status.heapHigh.push({ at: now(), action, rows, heapMB: heap });
  if (pendingRelease) {
    const p = pendingRelease;
    if (mem.total <= p.want) pendingRelease = null;
    else if (++p.samples >= 2) {
      status.notReleased.push({ at: now(), fromRows: p.fromRows, rows: p.rows, fromMB: p.fromMB, nowMB: mem.total, wantMB: Math.round(p.want) });
      pendingRelease = null;
    }
  }
  if (action !== 'load' || !rows) return;
  if (lastLoad && idleTotal !== null && rows * 4 <= lastLoad.rows && lastLoad.total > idleTotal) {
    const want = lastLoad.total - RELEASE_FRAC * (lastLoad.total - idleTotal);
    pendingRelease = { fromRows: lastLoad.rows, rows, fromMB: lastLoad.total, want, samples: 0 };
    if (mem.total <= want) pendingRelease = null;
    else pendingRelease.samples = 1;
  }
  lastLoad = { rows, total: mem.total };
}

// ---------------------------------------------------------------- synthetic data and levels
/** Tracks of `persons` walking for `rows / persons` steps, two teams. */
function writeTracks(file, rows) {
  if (existsSync(file)) return file;
  const persons = 40;
  const steps = Math.ceil(rows / persons);
  const parts = ['t,player,team,x,y,z\n'];
  let buf = '';
  for (let i = 0; i < steps; i++) {
    for (let p = 0; p < persons; p++) {
      const a = i / 80 + p;
      const r = 40 + p * 9;
      buf += `${(i / 10).toFixed(1)},p${p},${p % 2 ? 'blue' : 'red'},${(Math.cos(a) * r).toFixed(2)},${(Math.sin(a) * r).toFixed(2)},${(p % 4).toFixed(1)}\n`;
    }
    if (buf.length > 1 << 22) {
      parts.push(buf);
      buf = '';
    }
  }
  parts.push(buf);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, parts.join(''));
  return file;
}

/** A glTF binary of an n x n grid of boxes (`w` m each): levels of growing weight. */
function glbGrid(n, w) {
  const p = [];
  const idx = [];
  const box = [0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 3, 2, 6, 3, 6, 7, 1, 5, 6, 1, 6, 2, 0, 3, 7, 0, 7, 4];
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) {
      const x = (i - n / 2) * w * 2;
      const z = (j - n / 2) * w * 2;
      const h = w * (1 + ((i * 7 + j * 3) % 5));
      const base = p.length / 3;
      for (const [dx, dy, dz] of [[0, 0, 0], [w, 0, 0], [w, h, 0], [0, h, 0], [0, 0, w], [w, 0, w], [w, h, w], [0, h, w]]) p.push(x + dx, dy, z + dz);
      for (const k of box) idx.push(base + k);
    }
  const pos = Buffer.from(new Float32Array(p).buffer);
  const ind = Buffer.from(new Uint32Array(idx).buffer);
  const bin = Buffer.concat([pos, ind]);
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i++) {
    lo[i % 3] = Math.min(lo[i % 3], p[i]);
    hi[i % 3] = Math.max(hi[i % 3], p[i]);
  }
  const json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'level', mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: pos.length },
      { buffer: 0, byteOffset: pos.length, byteLength: ind.length },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: p.length / 3, type: 'VEC3', min: lo, max: hi },
      { bufferView: 1, componentType: 5125, count: idx.length, type: 'SCALAR' },
    ],
  };
  let js = Buffer.from(JSON.stringify(json));
  js = Buffer.concat([js, Buffer.alloc((4 - (js.length % 4)) % 4, 0x20)]);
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

function synthLevels() {
  const dir = join(OUT, 'levels');
  for (const [name, n] of [['soakA', 8], ['soakB', 60], ['soakC', 200]]) {
    const f = join(dir, 'soakgame', name, `${name}.glb`);
    if (existsSync(f)) continue;
    mkdirSync(join(f, '..'), { recursive: true });
    writeFileSync(f, glbGrid(n, 4));
  }
  return dir;
}

const dataFiles = () => {
  // One load a line; several files of one load separated by `|`.
  if (DATA_LIST)
    return readFileSync(DATA_LIST, 'utf8')
      .split(/\r?\n/)
      .map((l) => l.split('|').map((s) => s.trim()).filter((s) => s && existsSync(s)))
      .filter((l) => l.length);
  return [
    [writeTracks(join(OUT, 'files', 'soak-small.csv'), 50_000)],
    [writeTracks(join(OUT, 'files', 'soak-medium.csv'), 400_000)],
    [writeTracks(join(OUT, 'files', `soak-big-${BIG_ROWS}.csv`), BIG_ROWS)],
  ];
};

// ---------------------------------------------------------------- processes
const ps = (command, timeout = 60_000) =>
  new Promise((r) => execFile('powershell', ['-NoProfile', '-Command', command], { windowsHide: true, timeout }, (_e, out) => r(String(out ?? '').trim())));
const GAME = "steamapps\\\\common|C:\\\\Games\\\\|Wargaming|World_of_|Riot Games|Epic Games|EA Games|Ubisoft|Battle.net|GOG Galaxy\\\\Games";
const NOT_GAME = "steamwebhelper|Launcher|launcher|Steam\\.exe|EpicGamesLauncher|RiotClient|wgc|ErrorMonitor|Epic Online Services";
const gameRunning = async () =>
  (await ps(`@(Get-Process | Where-Object { $_.Path -match '${GAME}' -and $_.Path -notmatch '${NOT_GAME}' }).Count`)) !== '0';
const like = () => `*${OUT.replace(/'/g, "''")}*`;
/** Private memory (committed, not the working set Windows trims) of the app and its WebView2 processes (or of the soak's browser), MB. */
async function memoryMB(app) {
  if (TARGET === 'app') {
    const out = await ps(
      `$a = (Get-Process -Id ${app.proc.pid} -ErrorAction SilentlyContinue).PrivateMemorySize64; $w = (Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" | Where-Object { $_.CommandLine -like '${like()}' } | ForEach-Object { (Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue).PrivateMemorySize64 } | Measure-Object -Sum).Sum; "$a $w"`,
    );
    const [a, w] = out.split(/\s+/).map((x) => Number(x) || 0);
    return { app: Math.round(a / 2 ** 20), webview: Math.round(w / 2 ** 20), total: Math.round((a + w) / 2 ** 20) };
  }
  const out = await ps(
    `(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${join(OUT, 'browser-profile').replace(/'/g, "''")}*' } | ForEach-Object { (Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue).PrivateMemorySize64 } | Measure-Object -Sum).Sum`,
  );
  return { total: Math.round((Number(out) || 0) / 2 ** 20) };
}

// ---------------------------------------------------------------- the app / the browser
let app = null;

/** A TCP port free on 127.0.0.1 now. */
const freePort = () =>
  new Promise((ok, fail) => {
    const srv = createServer();
    srv.once('error', fail);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => ok(port));
    });
  });

/** The port of the app's own page server (`window-port.txt` in its data folder): the page must be on it. */
function ownPagePort() {
  try {
    return readFileSync(join(DATA, 'window-port.txt'), 'utf8').trim();
  } catch {
    return null;
  }
}

async function startApp() {
  // A port nobody listens on: two soaks with one seed once picked the same, and the second app's DevTools fell
  // back to [::1] while this probe drove the first app's page on 127.0.0.1 for an hour.
  const cdp = await freePort();
  const levels = LEVELS || synthLevels();
  const proc = spawn(EXE, [], {
    env: {
      ...process.env,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${cdp} --host-resolver-rules="MAP ${RELAY_HOST} ~NOTFOUND" --disable-features=CalculateNativeWinOcclusion --disable-renderer-backgrounding --disable-background-timer-throttling --renderer-process-limit=2 --num-raster-threads=2`,
      HEAT3D_HIDDEN_WINDOW: '1',
      HEAT3D_NO_UPDATE: '1',
      HEAT3D_DATA_DIR: DATA,
      WEBVIEW2_USER_DATA_FOLDER: join(OUT, 'webview2'),
      APPDATA: join(OUT, 'appdata'),
      HEAT3D_LEVELS: levels,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const a = { proc, cdp, log: '', exited: null, browser: null, page: null };
  // The app's own lines, kept in the run's folder too (what it said before a problem).
  const keep = (d) => {
    a.log = (a.log + d).slice(-20000);
    appendFileSync(join(OUT, 'app.log'), d);
  };
  proc.stdout.on('data', keep);
  proc.stderr.on('data', keep);
  proc.on('exit', (code) => (a.exited = code ?? 'killed'));
  app = a;
  await attach(120_000);
  return a;
}

async function startBrowser() {
  const ctx = await chromium.launchPersistentContext(join(OUT, 'browser-profile'), {
    channel: process.env.SOAK_CHANNEL || 'msedge',
    headless: true,
    viewport: { width: 1600, height: 900 },
    args: ['--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist', '--renderer-process-limit=2', '--num-raster-threads=2', '--disable-renderer-backgrounding', '--disable-background-timer-throttling'],
  });
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  page.on('crash', () => {
    status.crashes.push({ at: now(), what: 'the page crashed (renderer process)' });
    app.crashed = true;
  });
  await page.goto(URL_, { timeout: 120_000 });
  app = { ctx, page, exited: null, browser: null, log: '' };
  await page.waitForFunction(() => !!globalThis.__heat3dSoak && !!globalThis.__3dheat_engine, null, { timeout: 120_000 });
  return app;
}

/**
 * The app's page over a raw DevTools socket (only the page: Playwright's `connectOverCDP` attaches to every
 * worker too, and one busy worker held the whole attach for minutes while the page itself answered in 10 ms).
 * The same `evaluate` / `waitForFunction` the actions use on a Playwright page, and `cdp(method, params)`.
 */
class RawPage {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.waiting = new Map();
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      const w = this.waiting.get(m.id);
      if (!w) return;
      this.waiting.delete(m.id);
      if (m.error) w.reject(new Error(m.error.message));
      else w.resolve(m.result);
    };
    ws.onclose = () => {
      for (const w of this.waiting.values()) w.reject(new Error('the DevTools link closed'));
      this.waiting.clear();
      this.closed = true;
    };
  }

  static open(url, timeout = 10_000) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      const t = setTimeout(() => (ws.close(), reject(new Error('DevTools did not open'))), timeout);
      ws.onopen = () => (clearTimeout(t), resolve(new RawPage(ws)));
      ws.onerror = () => (clearTimeout(t), reject(new Error('DevTools refused')));
    });
  }

  cdp(method, params = {}, timeout = 60_000) {
    if (this.closed) return Promise.reject(new Error('the DevTools link closed'));
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => (this.waiting.delete(id), reject(new Error(`${method}: no answer in ${timeout / 1000} s`))), timeout);
      this.waiting.set(id, { resolve: (v) => (clearTimeout(t), resolve(v)), reject: (e) => (clearTimeout(t), reject(e)) });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  /** `fn` (a function or a source text) run in the page with `arg`; its value. */
  async evaluate(fn, arg, timeout = 600_000) {
    const expression = typeof fn === 'string' ? fn : `(${fn})(${arg === undefined ? '' : JSON.stringify(arg)})`;
    const r = await this.cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, timeout);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result?.value;
  }

  async waitForFunction(fn, arg, { timeout = 30_000 } = {}) {
    for (const until = Date.now() + timeout; ; await sleep(250)) {
      const left = until - Date.now();
      if (left <= 0) throw new Error('waitForFunction timed out');
      if (await this.evaluate(fn, arg ?? undefined, Math.max(1000, left)).catch(() => false)) return true;
    }
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* gone */
    }
  }
}

/** The app's page (attached only while a cycle reads it). */
async function attach(timeout = 30_000) {
  if (TARGET !== 'app') return app.page;
  for (const until = Date.now() + timeout; Date.now() < until; await sleep(500)) {
    if (app.exited !== null) throw new Error(`the app ended (${app.exited})`);
    if (app.page && !app.page.closed) return app.page;
    try {
      const list = await (await fetch(`http://127.0.0.1:${app.cdp}/json`, { signal: AbortSignal.timeout(5_000) })).json();
      const own = ownPagePort();
      const t = list.find((x) => x.type === 'page' && /^http:\/\/(127\.0\.0\.1:\d+|tauri\.localhost)\/(\?.*)?$/.test(x.url) && (!own || x.url.includes(`:${own}/`) || x.url.includes('tauri.localhost')));
      if (!t) continue;
      const p = await RawPage.open(t.webSocketDebuggerUrl);
      try {
        await p.waitForFunction(() => !!globalThis.__3dheat_engine, null, { timeout: 5_000 });
        // A build from before `src/soak/hook.ts` (to compare against): the same readings put in from here.
        await p.evaluate(OLD_BUILD_HOOK, undefined, 10_000);
      } catch (e) {
        p.close();
        throw e;
      }
      app.page = p;
      return p;
    } catch {
      /* not up, or not answering: again */
    }
  }
  throw new Error('no viewer page');
}

/** The DevTools link let go (attached, WebView2 grows by itself). */
async function detach() {
  if (TARGET !== 'app') return;
  app.page?.close();
  app.page = null;
}

/** Files for the page's `#soak-files` input, by path (no copy of their bytes). */
async function setFiles(p, files) {
  if (p instanceof RawPage) {
    const { root } = await p.cdp('DOM.getDocument', { depth: 1 });
    const { nodeId } = await p.cdp('DOM.querySelector', { nodeId: root.nodeId, selector: '#soak-files' });
    await p.cdp('DOM.setFileInputFiles', { nodeId, files });
    return;
  }
  await p.setInputFiles('#soak-files', files);
}

async function stopAll() {
  if (!app) return;
  if (TARGET === 'app') {
    await detach();
    await new Promise((r) => execFile('taskkill', ['/PID', String(app.proc.pid), '/T', '/F'], () => r()));
    await ps(`Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" | Where-Object { $_.CommandLine -like '${like()}' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`);
  } else {
    await app.ctx.close().catch(() => {});
  }
  app = null;
}

const start = () => (TARGET === 'app' ? startApp() : startBrowser());

/** An evaluate that gives up after `ms` (a page that hangs never answers). */
async function ask(fn, argv, ms = 15_000) {
  const p = app.page;
  if (!p) return { hung: true, why: 'no page' };
  const r = await Promise.race([(p instanceof RawPage ? p.evaluate(fn, argv, ms + 1000) : p.evaluate(fn, argv)).then((v) => ({ v }), (e) => ({ err: String(e).slice(0, 300) })), sleep(ms).then(() => ({ hung: true, why: `no answer in ${ms / 1000} s` }))]);
  return r;
}

/**
 * `__heat3dSoak` for app builds older than `src/soak/hook.ts`: health, state, mode, timeline and the device-loss
 * hook from the app's store (`__heat3dNative.store()`) and engine; no levels (the levels folder's module is not
 * reachable from outside in a built page).
 */
const OLD_BUILD_HOOK = `(async () => {
  if (globalThis.__heat3dSoak) return;
  const store = await globalThis.__heat3dNative?.store?.();
  if (!store) return;
  let h; const fresh = () => ({ frames: 0, gaps: [], maxGap: 0, longGaps: 0, longTasks: 0, longestTask: 0, errors: [] }); h = fresh();
  let last = performance.now();
  const beat = (t) => { h.frames++; const g = t - last; if (h.gaps.length < 20000) h.gaps.push(g); if (g > h.maxGap) h.maxGap = g; if (g >= 1000) h.longGaps++; last = t; requestAnimationFrame(beat); };
  requestAnimationFrame(beat);
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) { h.longTasks++; h.longestTask = Math.max(h.longestTask, e.duration); } }).observe({ type: 'longtask' }); } catch {}
  addEventListener('error', (e) => h.errors.length < 20 && h.errors.push('error: ' + e.message));
  addEventListener('unhandledrejection', (e) => h.errors.length < 20 && h.errors.push('rejection: ' + (e.reason && e.reason.message || e.reason)));
  const eng = () => globalThis.__3dheat_engine;
  globalThis.__heat3dSoak = {
    health() { const x = h; h = fresh(); const g = x.gaps.sort((a, b) => a - b); const q = (p) => g.length ? g[Math.min(g.length - 1, Math.floor(g.length * p))] : 0; const s = store.getState(); const e = eng();
      return { frames: x.frames, p50: q(0.5), p99: q(0.99), maxGap: x.maxGap, longGaps: x.longGaps, longTasks: x.longTasks, longestTask: x.longestTask, errors: x.errors, engineFrames: e && e.frameWork ? e.frameWork.n : 0, backend: e && e.live ? e.live.backend : null, rows: s.dataset ? s.dataset.count : 0, level: s.level ? (s.level.name || s.level.kind) : null, mode: s.mode, load: { active: s.load.active, error: s.load.error, label: s.load.label }, heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null }; },
    state() { const s = store.getState(); return { rows: s.dataset ? s.dataset.count : 0, loading: s.load.active, error: s.load.error, level: s.level ? (s.level.name || s.level.kind) : null }; },
    async levels() { return []; },
    async openLevel() { return false; },
    setMode(m) { store.getState().setMode(m); },
    seek(f) { const s = store.getState(); const r = s.dataset && s.dataset.timeRange; if (r) s.seek(r[0] + (r[1] - r[0]) * f); },
    play(on) { store.getState().setPlaying(on); },
    loseDevice(k) { const e = eng(); return e && e.simulateDeviceLoss ? e.simulateDeviceLoss(k) : false; },
    old: true,
  };
})()`;

// ---------------------------------------------------------------- actions
const MODES = ['heat-simple', 'heat-difference', 'heat-teams', 'heat-lines', 'team'];

async function actLoad() {
  const files = dataFiles();
  const file = pick(files);
  loadedKey = files.indexOf(file);
  const what = `${file.length} file(s) (${file[0].split(/[\\/]/).pop().replace(/^(soak-[a-z]+).*$/, '$1')}${file.length > 1 ? ', ...' : ''})`;
  const p = app.page;
  await p.evaluate(() => {
    document.getElementById('soak-files')?.remove();
    const i = document.createElement('input');
    i.type = 'file';
    i.multiple = true;
    i.id = 'soak-files';
    i.style.display = 'none';
    document.body.appendChild(i);
  });
  await setFiles(p, file);
  await p.evaluate(() => {
    const dt = new DataTransfer();
    for (const f of document.getElementById('soak-files').files) dt.items.add(f);
    document.querySelector('.stage')?.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  });
  const ready = await p
    .waitForFunction(() => {
      const b = document.querySelector('[data-testid=load-card-go]');
      return b && !b.disabled;
    }, null, { timeout: 120_000 })
    .then(() => true, () => false);
  if (!ready) return `no Load button for ${what}`;
  const t0 = Date.now();
  await p.evaluate(() => document.querySelector('[data-testid=load-card-go]').click());
  // Until the rows are in and drawn (no load running, the card gone), at most 10 min.
  let rows = 0;
  for (const until = Date.now() + 600_000; Date.now() < until; await sleep(1000)) {
    const r = await ask(() => ({ ...globalThis.__heat3dSoak.state(), card: !!document.querySelector('[data-testid=load-card-go]') }));
    if (r.hung) return 'the page stopped answering during the load';
    if (r.v && !r.v.card && !r.v.loading && Date.now() - t0 > 1500) {
      rows = r.v.rows;
      break;
    }
  }
  return `${what}: ${rows} rows in ${((Date.now() - t0) / 1000).toFixed(1)} s`;
}

async function actLevel() {
  const r = await ask(() => globalThis.__heat3dSoak.levels(), undefined, 60_000);
  const list = r.v ?? [];
  if (!list.length) return 'no levels';
  const path = pick(list);
  const t0 = Date.now();
  const o = await ask((x) => globalThis.__heat3dSoak.openLevel(x), path, 600_000);
  if (o.hung) return `level did not open in 10 min`;
  return `a level (${list.indexOf(path) + 1}/${list.length}) in ${((Date.now() - t0) / 1000).toFixed(1)} s`;
}

async function actMode() {
  const m = pick(MODES);
  await ask((x) => globalThis.__heat3dSoak.setMode(x), m);
  await sleep(3000);
  return m;
}

async function actScrub() {
  await ask(() => globalThis.__heat3dSoak.play(true));
  for (let i = 0; i < 30; i++) {
    await ask((f) => globalThis.__heat3dSoak.seek(f), rand());
    await sleep(200);
  }
  await ask(() => globalThis.__heat3dSoak.play(false));
  await sleep(500);
  await ask(() => globalThis.__heat3dSoak.play(true));
  return 'scrubbed 30 times';
}

let lossN = 0;
async function actLose() {
  const kind = TARGET === 'app' && lossN++ % 2 ? 'panic' : 'device';
  const r = await ask((k) => globalThis.__heat3dSoak.loseDevice(k), kind);
  await sleep(15_000);
  return `device lost (${kind}): ${r.v ? 'test hook ran' : 'no test hook on this renderer'}`;
}

async function actMinimise() {
  if (TARGET !== 'app') return 'skipped (browser)';
  if (await gameRunning()) {
    count(status.skipped, 'minimise (a game runs)');
    return 'skipped (a game runs)';
  }
  const script = `
Add-Type -Name W -Namespace S -MemberDefinition '[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c); [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int cx, int cy, uint f); public delegate bool E(IntPtr h, IntPtr l); [DllImport("user32.dll")] public static extern bool EnumWindows(E e, IntPtr l); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p); [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint c);'
$found = New-Object System.Collections.Generic.List[IntPtr]
[S.W]::EnumWindows({ param($h, $l) $p = 0; [void][S.W]::GetWindowThreadProcessId($h, [ref]$p); if ($p -eq ${app.proc.pid} -and [S.W]::GetWindow($h, 4) -eq [IntPtr]::Zero) { $found.Add($h) }; $true }, [IntPtr]::Zero) | Out-Null
foreach ($h in $found) {
  [void][S.W]::SetWindowPos($h, [IntPtr]::Zero, -32000, -32000, 0, 0, 0x0015)
  [void][S.W]::ShowWindow($h, 7); Start-Sleep -Milliseconds 4000
  [void][S.W]::ShowWindow($h, 4); Start-Sleep -Milliseconds 4000
  [void][S.W]::ShowWindow($h, 0)
}
$found.Count`;
  const n = await ps(script);
  return `minimised and restored ${n} window(s)`;
}

async function actHog() {
  if (await gameRunning()) {
    count(status.skipped, 'gpu hog (a game runs)');
    return 'skipped (a game runs)';
  }
  const b = await chromium.launch({ channel: process.env.SOAK_CHANNEL || 'msedge', headless: true, args: ['--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist', '--renderer-process-limit=1'] });
  try {
    const p = await b.newPage();
    // WebGPU wants a secure page: an https address the probe answers itself.
    await p.route('https://soak-hog.invalid/', (r) => r.fulfill({ body: '<html><body>hog</body></html>', contentType: 'text/html' }));
    await p.goto('https://soak-hog.invalid/');
    const ran = p.evaluate(async () => {
      const ad = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
      if (!ad) return 'no WebGPU';
      const dev = await ad.requestDevice();
      const n = 1 << 22;
      const buf = dev.createBuffer({ size: n * 4, usage: GPUBufferUsage.STORAGE });
      const mod = dev.createShaderModule({ code: `@group(0) @binding(0) var<storage, read_write> a: array<f32>; @compute @workgroup_size(256) fn main(@builtin(global_invocation_id) id: vec3u) { var x = a[id.x]; for (var i = 0u; i < 4000u; i++) { x = sin(x) * 1.0001 + 0.5; } a[id.x] = x; }` });
      const pipe = dev.createComputePipeline({ layout: 'auto', compute: { module: mod, entryPoint: 'main' } });
      const bg = dev.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: buf } }] });
      const until = performance.now() + 40_000;
      let k = 0;
      while (performance.now() < until) {
        const enc = dev.createCommandEncoder();
        const pass = enc.beginComputePass();
        pass.setPipeline(pipe);
        pass.setBindGroup(0, bg);
        pass.dispatchWorkgroups(n / 256);
        pass.end();
        dev.queue.submit([enc.finish()]);
        await dev.queue.onSubmittedWorkDone();
        k++;
      }
      return `${k} heavy dispatches`;
    });
    await actScrub();
    return `second GPU program: ${await ran}`;
  } finally {
    await b.close().catch(() => {});
  }
}

async function actSession() {
  const [delay, jitter, loss] = IMPAIR.split(',');
  const t0 = Date.now();
  const child = spawn(process.execPath, [join(import.meta.dirname, 'smoke-session-roles.mjs'), '--delay', delay, '--jitter', jitter, '--loss', loss], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let out = '';
  child.stdout.on('data', (d) => (out = (out + d).slice(-4000)));
  child.stderr.on('data', (d) => (out = (out + d).slice(-4000)));
  const code = await Promise.race([new Promise((r) => child.on('exit', r)), sleep(15 * 60_000).then(() => 'timeout')]);
  if (code === 'timeout') {
    child.kill();
    status.hangs.push({ at: now(), action: 'session', why: 'the session run did not end in 15 min', tail: out.slice(-600) });
    return 'HUNG';
  }
  if (code !== 0) status.errors.push({ at: now(), action: 'session', why: `session run exit ${code}`, tail: out.slice(-600) });
  return `session run exit ${code} in ${((Date.now() - t0) / 1000).toFixed(0)} s`;
}

// ---------------------------------------------------------------- health
const reportsSeen = new Set();
function newReports() {
  const dir = join(DATA, 'crash-reports');
  if (!existsSync(dir)) return [];
  const got = [];
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.json') || reportsSeen.has(f)) continue;
    reportsSeen.add(f);
    try {
      const r = JSON.parse(readFileSync(join(dir, f), 'utf8')).report;
      got.push({ kind: r.kind, severity: r.severity, type: r.exception?.type, message: String(r.exception?.message ?? '').slice(0, 200), context: r.context });
    } catch {
      /* written meanwhile */
    }
  }
  return got;
}

/** Which load of the list is in (memory is compared between samples of the same load). */
let loadedKey = -1;
let loadingSince = 0;
let lastEngineFrames = -1;
let engineStillCycles = 0;

/** Reads the page; true when it is healthy enough to go on. */
async function check(action) {
  if (TARGET === 'app' && app.exited !== null) {
    status.crashes.push({ at: now(), action, what: `the app ended (${app.exited})`, log: app.log.slice(-1500) });
    return false;
  }
  if (app.crashed) return false;
  for (const r of newReports()) {
    const entry = { at: now(), action, ...r };
    if (r.kind === 'freeze') status.hangs.push({ ...entry, why: 'the app watchdog saw the window stuck' });
    else if (r.kind === 'crash' || r.severity === 'fatal') status.crashes.push(entry);
    else status.errors.push(entry);
  }
  const r = await ask(() => globalThis.__heat3dSoak.health());
  if (r.hung || r.err) {
    status.hangs.push({ at: now(), action, why: r.why ?? r.err });
    return false;
  }
  const h = r.v;
  status.last = { at: now(), action, ...h, errors: h.errors.length };
  // V8's own heap apart from the array buffers' memory: `performance.memory.usedJSHeapSize` counts both, and a
  // load's columns are array buffers outside the 4 GB heap (6.3 GB "heap" for 36.7M rows of which 0.1 GB were
  // objects, FB12-D1). The arrays are judged against the tab's pool, not the heap.
  if (app.page instanceof RawPage) {
    const u = await app.page.cdp('Runtime.getHeapUsage', {}, 10_000).catch(() => null);
    if (u) {
      status.last.heapMB = Math.round(u.usedSize / 2 ** 20);
      status.last.arraysMB = Math.round((u.backingStorageSize ?? 0) / 2 ** 20);
    }
    // What the core's datasets hold (`HelloReply.held_bytes`): shared with the window, so not in either
    // process's private bytes, where a 10M-row dataset hardly showed.
    const hello = await ask(() => globalThis.__heat3dNative?.hello?.().then((x) => x.heldBytes ?? null));
    if (hello.v != null) status.last.coreMB = Math.round(hello.v / 2 ** 20);
  }
  status.frames.p99Worst = Math.max(status.frames.p99Worst, Math.round(h.p99));
  status.frames.maxGapWorst = Math.max(status.frames.maxGapWorst, Math.round(h.maxGap));
  if (h.maxGap >= 5000) status.freezes.push({ at: now(), action, gapMs: Math.round(h.maxGap), longestTask: Math.round(h.longestTask) });
  for (const e of h.errors) if (status.errors.length < 400) status.errors.push({ at: now(), action, why: e });
  if (h.frames === 0) {
    status.hangs.push({ at: now(), action, why: 'no frames at all since the last check' });
    return false;
  }
  // The engine's own frames: standing still over two checks while the page draws = a stopped view.
  if (lastEngineFrames >= 0 && h.engineFrames === lastEngineFrames) engineStillCycles++;
  else engineStillCycles = 0;
  lastEngineFrames = h.engineFrames;
  if (engineStillCycles === 2) status.stuck.push({ at: now(), action, why: 'the engine drew no frame over two checks', backend: h.backend });
  if (h.load.active) {
    loadingSince ||= Date.now();
    if (Date.now() - loadingSince > 600_000) {
      status.stuck.push({ at: now(), action, why: `loading for 10 min: ${h.load.label}` });
      loadingSince = Date.now();
    }
  } else loadingSince = 0;
  return true;
}

async function recover(action) {
  log(`  not healthy after ${action}: waiting 60 s for the app's own recovery`);
  await detach();
  await sleep(60_000);
  try {
    if (app.exited === null && !app.crashed) {
      await attach(30_000);
      const r = await ask(() => globalThis.__heat3dSoak.health());
      if (!r.hung && !r.err && r.v.frames > 0) {
        log('  came back by itself');
        return;
      }
    }
  } catch {
    /* still gone */
  }
  log('  still stuck: restarting');
  status.restarts++;
  await stopAll();
  lastEngineFrames = -1;
  await start();
}

// ---------------------------------------------------------------- the lock (agent rules)
const LOCK_PY = 'E:\\projects\\3DHeat-Data\\work\\gpu-lock.py';
const lockRun = (what) => new Promise((r) => execFile('python', ['-I', LOCK_PY, what, `soak-${OUT.split(/[\\/]/).pop()}`], { windowsHide: true }, (e) => r(!e)));
/**
 * `--lock`: the run goes in holds of at most 18 min (the lock's 20 min, never renewed); between them, while others
 * may hold it, the app stays open but idle (paused, no DevTools) - hours of an open app still count.
 */
const lock = { on: false, held: false, since: 0, activeMs: 0, idleMs: 0 };
async function lockTurn() {
  if (!lock.on) return true;
  if (lock.held && Date.now() - lock.since > 18 * 60_000) {
    await lockRun('free');
    lock.held = false;
    lock.activeMs += Date.now() - lock.since;
    log('  lock freed (18 min hold); the app idles until it is ours again');
    await attach().catch(() => {});
    await ask(() => globalThis.__heat3dSoak.play(false)).catch(() => {});
    await detach();
  }
  if (!lock.held && (await lockRun('take'))) {
    lock.held = true;
    lock.since = Date.now();
    log('  lock taken');
  }
  return lock.held;
}

// ---------------------------------------------------------------- the run
async function main() {
  if (flag('fresh')) rmSync(OUT, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  mkdirSync(OUT, { recursive: true });
  lock.on = flag('lock') && existsSync(LOCK_PY);
  dataFiles();
  newReports();
  log(`soak ${TARGET} for ${HOURS} h, seed ${seed}, status ${STATUS}`);
  // Asked every second: many agents wait for the same lock and it goes to whoever asks first after a free.
  while (lock.on && !(await lockTurn())) await sleep(1_000);
  await start();
  // The hours count from the app's start (not the wait for the lock).
  const end = Date.now() + HOURS * 3.6e6;
  status.started = now();
  newReports();
  const actions = [
    ['load', actLoad, 3],
    ['level', actLevel, 2],
    ['mode', actMode, 4],
    ['scrub', actScrub, 4],
    ...(flag('device-loss') ? [['lose', actLose, 1]] : []),
    ...(flag('minimise') ? [['minimise', actMinimise, 1]] : []),
    ...(flag('gpu-hog') ? [['hog', actHog, 1]] : []),
  ];
  const weighted = actions.flatMap((a) => Array(a[2]).fill(a));
  // A load first: the other actions need data.
  let first = true;
  try {
    while (Date.now() < end) {
      if (!(await lockTurn())) {
        // Idle: the app open, untouched; its crash reports and its end still count.
        const t = Date.now();
        await sleep(5_000);
        lock.idleMs += Date.now() - t;
        status.idleHours = Number((lock.idleMs / 3.6e6).toFixed(3));
        if (TARGET === 'app' && app.exited !== null) {
          status.crashes.push({ at: now(), action: 'idle', what: `the app ended (${app.exited})`, log: app.log.slice(-1500) });
          await recover('idle');
        }
        for (const r of newReports()) (r.kind === 'crash' ? status.crashes : r.kind === 'freeze' ? status.hangs : status.errors).push({ at: now(), action: 'idle', ...r });
        writeStatus();
        continue;
      }
      status.cycles++;
      const [name, fn] = first ? actions[0] : SESSION_EVERY && status.cycles % SESSION_EVERY === 0 ? ['session', actSession] : pick(weighted);
      first = false;
      count(status.actions, name);
      let said = '';
      try {
        if (TARGET === 'app' && name !== 'session') await attach();
        said = await fn();
      } catch (e) {
        said = `failed: ${String(e).slice(0, 200)}`;
        status.errors.push({ at: now(), action: name, why: said });
      }
      const ok = name === 'session' ? true : await check(name).catch((e) => (status.hangs.push({ at: now(), action: name, why: String(e).slice(0, 200) }), false));
      const mem = await memoryMB(app);
      if (status.last?.coreMB != null) mem.held = status.last.coreMB + (status.last.arraysMB ?? 0);
      status.memory.push({ h: Number(((Date.now() - Date.parse(status.started)) / 3.6e6).toFixed(3)), ...mem, rows: status.last?.rows ?? 0, heapMB: status.last?.heapMB ?? null, arraysMB: status.last?.arraysMB ?? null, key: loadedKey });
      if (status.memory.length > 2000) status.memory.splice(1, 1);
      judgeMemory(name, mem);
      log(`#${status.cycles} ${name}: ${said} | ${ok ? 'ok' : 'NOT OK'} | p99 ${Math.round(status.last?.p99 ?? 0)} ms max ${Math.round(status.last?.maxGap ?? 0)} ms | ${mem.total} MB`);
      writeStatus();
      if (!ok) await recover(name);
      // The app on its own for the rest of the cycle (no DevTools), playing.
      if (TARGET === 'app') await detach();
      await sleep(Math.max(2000, CYCLE_S * 1000 * (0.5 + rand())));
    }
  } finally {
    await stopAll().catch(() => {});
    if (lock.held) await lockRun('free');
  }
  // Leak: growth of memory against samples of the same load (a big load is not a leak), over the last 80 % of
  // the run, least squares, MB per hour.
  const m = status.memory.filter((x) => x.h >= status.hoursRun * 0.2 && x.key >= 0);
  const byKey = new Map();
  for (const x of m) byKey.set(x.key, [...(byKey.get(x.key) ?? []), x]);
  const pts = [];
  for (const xs of byKey.values()) {
    if (xs.length < 2) continue;
    const mean = xs.reduce((a, x) => a + x.total, 0) / xs.length;
    for (const x of xs) pts.push({ h: x.h, d: x.total - mean });
  }
  let slope = 0;
  if (pts.length >= 5) {
    const mx = pts.reduce((a, x) => a + x.h, 0) / pts.length;
    const my = pts.reduce((a, x) => a + x.d, 0) / pts.length;
    slope = pts.reduce((a, x) => a + (x.h - mx) * (x.d - my), 0) / Math.max(1e-9, pts.reduce((a, x) => a + (x.h - mx) ** 2, 0));
  }
  status.leakMBperHour = Math.round(slope);
  const leak = status.hoursRun >= 1 && slope > LEAK_MB_H;
  const bad = status.hangs.length + status.crashes.length + status.stuck.length + status.freezes.length + status.restarts + status.heapHigh.length + status.notReleased.length;
  status.verdict = bad || leak ? 'FAIL' : 'PASS';
  writeStatus();
  log(`${status.verdict}: ${status.hoursRun} h, ${status.cycles} cycles, hangs ${status.hangs.length}, freezes ${status.freezes.length}, stuck ${status.stuck.length}, crashes ${status.crashes.length}, restarts ${status.restarts}, heap over ${HEAP_MB_MAX} MB ${status.heapHigh.length}, not released ${status.notReleased.length}, memory ${slope.toFixed(0)} MB/h`);
  process.exitCode = status.verdict === 'PASS' ? 0 : 1;
}

main().catch(async (e) => {
  status.verdict = 'ERROR';
  status.errors.push({ at: now(), why: String(e?.stack ?? e).slice(0, 1000) });
  writeStatus();
  console.error(e);
  await stopAll().catch(() => {});
  process.exitCode = 2;
});
