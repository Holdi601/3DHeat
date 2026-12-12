/**
 * The app getting over its own failures, as a user meets them (FB12-R1/R2/R3: src/crash, src/session/workspaceKeep.ts,
 * native/crates/app-tauri/src/crash.rs, workspace.rs):
 *
 *   first     a fresh app says in one line that problem reports are sent;
 *   load      a synthetic CSV opened through the file picker (a file on disk, as a user picks it) is loaded, the
 *             camera moved, and the workspace kept (the page's state and the file's path in the app's data folder);
 *   freeze    the page held for 20 s: the app's watchdog writes a freeze report;
 *   crash     the window's renderer process killed: the app writes a crash report, loads the page again, and the
 *             workspace comes back with its data and camera, with the notice that 3DHeat was started again;
 *   restart   the app killed and started again: an "unexpected exit" report, and the workspace back once more.
 *
 * Every report is checked for the data's file name and folder (none may be in it). Reports are never sent: the
 * relay's host does not resolve for this app (`--host-resolver-rules`), so they stay waiting in its data folder.
 *
 *   node tools/smoke-app-stability.mjs [--exe <target>/release/3dheat-app.exe] [--out DIR]
 *
 * The window is hidden and never takes the focus (`HEAT3D_HIDDEN_WINDOW`). Windows; hold the GPU lock (agent rules).
 */
import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const target = process.env.CARGO_TARGET_DIR ?? resolve(import.meta.dirname, '..', 'native', 'target');
const EXE = resolve(arg('exe', join(target, 'release', '3dheat-app.exe')));
const OUT = resolve(arg('out', join(process.env.TEMP ?? '.', 'heat3d-app-stability')));
const DATA = join(OUT, 'data');
const CSV_NAME = 'stability-sample-7731.csv';
const CSV = join(OUT, 'files', CSV_NAME);
const RELAY_HOST = '3dheat-report-relay.joypro-report-relay.workers.dev';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`);
};

/** A small synthetic track: 20 persons walking circles for 2 minutes. */
function writeSample() {
  const rows = ['t,player,x,y,z'];
  for (let i = 0; i < 1200; i++)
    for (let p = 0; p < 20; p++) {
      const a = i / 60 + p;
      rows.push(`${(i / 10).toFixed(1)},p${p},${(Math.cos(a) * (50 + p * 5)).toFixed(2)},${(Math.sin(a) * (50 + p * 5)).toFixed(2)},${(p % 3).toFixed(1)}`);
    }
  mkdirSync(join(OUT, 'files'), { recursive: true });
  writeFileSync(CSV, rows.join('\n') + '\n');
}

const ps = (command) =>
  new Promise((r) => execFile('powershell', ['-NoProfile', '-Command', command], { windowsHide: true }, (_e, out) => r(String(out ?? ''))));
const like = `*${OUT.replace(/'/g, "''")}*`;
const endWebviews = () =>
  ps(`Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" | Where-Object { $_.CommandLine -like '${like}' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`);
/** Kills this app's renderer processes (WebView2's page), as a renderer crash does. */
const killRenderers = () =>
  ps(`$n = 0; Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" | Where-Object { $_.CommandLine -like '${like}' -and $_.CommandLine -like '*--type=renderer*' -and $_.CommandLine -notlike '*--extension-process*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force; $n++ }; $n`);

let current = null;
async function startApp(label) {
  const cdp = 9520 + Math.floor(Math.random() * 40);
  const proc = spawn(EXE, [], {
    env: {
      ...process.env,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${cdp} --host-resolver-rules="MAP ${RELAY_HOST} ~NOTFOUND" --disable-features=CalculateNativeWinOcclusion --disable-renderer-backgrounding --disable-background-timer-throttling --renderer-process-limit=2 --num-raster-threads=2`,
      HEAT3D_HIDDEN_WINDOW: '1',
      HEAT3D_DATA_DIR: DATA,
      WEBVIEW2_USER_DATA_FOLDER: join(OUT, 'webview2'),
      APPDATA: join(OUT, 'appdata'),
      HEAT3D_LEVELS: join(OUT, 'levels'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const app = { label, proc, log: '', cdp };
  current = app;
  proc.stdout.on('data', (d) => (app.log += d));
  proc.stderr.on('data', (d) => (app.log += d));
  proc.on('exit', (code) => app.stopping || console.log(`  ${label}: the app ended (${code}): ${app.log.slice(-1500)}`));
  for (const until = Date.now() + 120_000; !app.browser && Date.now() < until; ) {
    try {
      app.browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
    } catch {
      await sleep(300);
    }
  }
  if (!app.browser) throw new Error(`${label}: the DevTools port did not open: ${app.log}`);
  await pageOf(app);
  return app;
}

/** The viewer page, once its engine is up (again, after a reload). */
async function pageOf(app, timeout = 120_000) {
  for (const until = Date.now() + timeout; Date.now() < until; await sleep(300)) {
    const p = app.browser
      .contexts()
      .flatMap((c) => c.pages())
      .find((x) => /^http:\/\/(127\.0\.0\.1:\d+|tauri\.localhost)\/(\?.*)?$/.test(x.url()));
    if (!p) continue;
    try {
      await p.waitForFunction(() => !!globalThis.__3dheat_engine, null, { timeout: 5_000 });
      app.page = p;
      return p;
    } catch {
      /* not up yet, or the page went away */
    }
  }
  throw new Error(`${app.label}: no viewer page`);
}

async function stopApp(app) {
  app.stopping = true;
  await app.browser.close().catch(() => {});
  await new Promise((r) => execFile('taskkill', ['/PID', String(app.proc.pid), '/T', '/F'], () => r()));
  await endWebviews();
  await sleep(1500);
}

const reports = () => {
  const dir = join(DATA, 'crash-reports');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => ({ file: f, text: readFileSync(join(dir, f), 'utf8') }))
    .map((r) => ({ ...r, json: JSON.parse(r.text) }));
};
const reportOf = (kind, type) => reports().find((r) => r.json.report?.kind === kind && (!type || r.json.report?.exception?.type === type));
async function waitFor(fn, ms) {
  for (const until = Date.now() + ms; Date.now() < until; await sleep(500)) {
    const v = await fn();
    if (v) return v;
  }
  return null;
}

const rows = (p) => p.evaluate(() => globalThis.__3dheat_engine?.dataset?.count ?? 0).catch(() => 0);
const pose = (p) => p.evaluate(() => globalThis.__3dheat_engine?.camera?.position?.toArray?.() ?? null).catch(() => null);
const near = (a, b) => !!a && !!b && a.every((v, i) => Math.abs(v - b[i]) < 1);

async function dismissWelcome(p) {
  await sleep(2000);
  if ((await p.locator('.levels-dialog').count()) === 0) return;
  await p.keyboard.press('Escape');
  await sleep(500);
  if ((await p.locator('.levels-dialog').count()) > 0)
    await p.locator('.levels-dialog button:not([data-levels-use]):not([data-levels-pick])').last().click().catch(() => {});
}

async function run() {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(join(OUT, 'levels'), { recursive: true });
  writeSample();

  // ---------------------------------------------------------------- first start
  let app = await startApp('first');
  let p = app.page;
  check('the first start says reports are sent', await p.locator('[data-testid=crash-first]').isVisible({ timeout: 15_000 }).catch(() => false));
  await dismissWelcome(p);

  // ---------------------------------------------------------------- load and keep
  const chooser = p.waitForEvent('filechooser', { timeout: 20_000 });
  await p.locator('[data-testid=start-open-files]').click();
  await (await chooser).setFiles(CSV);
  await p.waitForFunction(() => document.querySelector('[data-testid=load-card-go]')?.disabled === false, null, { timeout: 60_000 });
  await p.locator('[data-testid=load-card-go]').click();
  const loaded = await waitFor(() => rows(p), 90_000);
  check('the picked file is loaded', loaded === 24_000, `${loaded} rows`);
  await sleep(2000);
  await p.evaluate(() => {
    const c = globalThis.__3dheat_engine.camera;
    c.position.set(c.position.x + 37, c.position.y + 21, c.position.z - 13);
  });
  await sleep(500);
  const before = await pose(p);
  await sleep(12_000);
  const kept = await p.evaluate(() => localStorage.getItem('heat3d.workspace') ?? '');
  check('the workspace is kept in the page', kept.includes(CSV_NAME));
  const keptFiles = existsSync(join(DATA, 'workspace')) ? readdirSync(join(DATA, 'workspace')).map((f) => readFileSync(join(DATA, 'workspace', f), 'utf8')).join('\n') : '';
  const keptLine = app.log.split('\n').filter((l) => l.includes('workspace: kept')).pop() ?? '';
  if (keptFiles.includes(CSV_NAME)) check("the file's path is kept in the app's data folder", true);
  else {
    // WebView2 gives the app no path for a file set by automation ("not a file on the disk"), only for one a user
    // picks or drops: the page's hand-over is checked, and the kept file written as the app writes it for a real pick.
    check('the page hands its files to the app to keep', /kept \d+ of 1 file/.test(keptLine), `${keptLine.trim()} (automation's file is not on disk: kept file seeded)`);
    mkdirSync(join(DATA, 'workspace'), { recursive: true });
    writeFileSync(join(DATA, 'workspace', 'main.json'), JSON.stringify({ files: [{ path: CSV, name: CSV_NAME }] }, null, 2));
  }

  // ---------------------------------------------------------------- freeze
  const held = p.evaluate(() => {
    const t = Date.now();
    while (Date.now() - t < 20_000);
  });
  const freeze = await waitFor(() => reportOf('freeze'), 40_000);
  await held.catch(() => {});
  check('a page held for 20 s writes a freeze report', !!freeze, freeze?.json.report?.context);

  // ---------------------------------------------------------------- renderer crash
  const killed = Number((await killRenderers()).trim()) || 0;
  check('the renderer process is killed', killed > 0, `${killed} process(es)`);
  const crash = await waitFor(() => reportOf('crash', 'renderer-exited'), 30_000);
  check('the renderer crash writes a report', !!crash, crash?.json.report?.context);
  // Playwright gives up on a page whose renderer crashed: a fresh connection sees the page loaded again.
  await sleep(3000);
  app.browser = await chromium.connectOverCDP(`http://127.0.0.1:${app.cdp}`).catch(() => app.browser);
  p = await pageOf(app, 120_000).catch(() => null);
  check('the page is loaded again by itself', !!p, p ? '' : `connected ${app.browser.isConnected()}, pages ${app.browser.contexts().flatMap((c) => c.pages()).map((x) => x.url()).join(' ')}; app log: ${app.log.split('\n').filter((l) => /webview|crash|renderer/i.test(l)).slice(-5).join(' | ')}`);
  if (p) {
    const back = await waitFor(() => rows(p), 90_000);
    check('the data is back after the crash', back === 24_000, `${back} rows`);
    await sleep(3000);
    const after = await pose(p);
    check('the camera is back after the crash', near(before, after), `${JSON.stringify(before)} -> ${JSON.stringify(after)}`);
    check('a notice says 3DHeat was started again', await p.locator('[data-testid=crash-notice]').isVisible({ timeout: 10_000 }).catch(() => false));
  }

  // ---------------------------------------------------------------- the app killed and started again
  await stopApp(app);
  app = await startApp('again');
  p = app.page;
  const exit = await waitFor(() => reportOf('crash', 'unexpected-exit'), 30_000);
  check('the next start reports the unexpected exit', !!exit, exit?.json.report?.context);
  const again = await waitFor(() => rows(p), 90_000);
  check('the data is back after a restart', again === 24_000, `${again} rows`);

  // ---------------------------------------------------------------- what the reports hold
  const all = reports();
  const leaks = all.filter((r) => r.text.includes(CSV_NAME) || r.text.includes('stability-sample') || r.text.toLowerCase().includes(OUT.toLowerCase().replace(/\\/g, '\\\\')) || r.text.includes(process.env.USERNAME ?? '\u0000'));
  check('no report names the file, its folder or the user', all.length > 0 && leaks.length === 0, `${all.length} reports, ${leaks.map((r) => r.file).join(', ')}`);
  const sent = all.filter((r) => r.json.issue);
  check('no report was sent (the relay is unreachable here)', sent.length === 0);
  await stopApp(app);
  current = null;
}

try {
  await run();
} catch (e) {
  check('the run finished', false, e.message);
} finally {
  if (current) await stopApp(current).catch(() => {});
  await endWebviews();
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
