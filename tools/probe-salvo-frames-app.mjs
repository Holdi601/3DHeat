/**
 * Frame times of the 3DHeat app with every ship's aim and shells drawn (render/salvoLines.ts), against none: a
 * converted World of Warships replay loaded as a user loads it (dropped on the view, the load card's Load), the
 * match replay, the whole match in view, the same stretch played with the aid off and with every ship's volleys.
 * Exit code 1 when the volleys cost more than a frame at the 99th percentile or two at the longest gap.
 *
 *   node tools/probe-salvo-frames-app.mjs <replay.parquet> [--exe <target>/release/3dheat-app.exe] [--out DIR]
 *
 * The app runs with its window hidden and its own data folder (tools/own-app-env.mjs). Hold the GPU lock and
 * check that no game runs first (agent rules).
 */
import { execFile, spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { ownAppEnv, RELAY_OFF } from './own-app-env.mjs';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const FILE = resolve(process.argv[2] ?? '');
if (!process.argv[2]) throw new Error('a converted replay (.parquet) is needed');
const EXE = resolve(arg('exe', 'H:/cargo-targets/aim-shells/release/3dheat-app.exe'));
const OUT = resolve(arg('out', 'H:/temp/aim-shells/app'));
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const cdp = 9520 + Math.floor(Math.random() * 40);
const proc = spawn(EXE, [], {
  env: {
    ...ownAppEnv(OUT),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `${RELAY_OFF} --remote-debugging-port=${cdp} --disable-features=CalculateNativeWinOcclusion --disable-renderer-backgrounding --disable-background-timer-throttling --renderer-process-limit=2 --num-raster-threads=2`,
    HEAT3D_HIDDEN_WINDOW: '1',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
  windowsHide: true,
});
let log = '';
proc.stdout.on('data', (d) => (log += d));
proc.stderr.on('data', (d) => (log += d));

const stop = async () => {
  await new Promise((r) => execFile('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true }, () => r()));
  const like = `*${OUT.replace(/'/g, "''")}*`;
  await new Promise((r) =>
    execFile('powershell', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" | Where-Object { $_.CommandLine -like '${like}' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`], { windowsHide: true }, () => r()),
  );
};

let failed = false;
try {
  let browser = null;
  for (const until = Date.now() + 120_000; !browser && Date.now() < until; ) {
    try {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
    } catch {
      await sleep(300);
    }
  }
  if (!browser) throw new Error(`the DevTools port did not open: ${log.slice(-800)}`);
  // The viewer's page; found again when the app has replaced it (a reload after a load, its watchdog).
  let found = null;
  const pageNow = async () => {
    if (found && !found.isClosed()) return found;
    found = null;
    for (let i = 0; i < 600 && !found; i++) {
      found = browser.contexts().flatMap((c) => c.pages()).find((x) => !x.isClosed() && /^http:\/\/(127\.0\.0\.1:\d+|tauri\.localhost)\/(\?.*)?$/.test(x.url())) ?? null;
      if (!found) await sleep(100);
    }
    if (!found) throw new Error('no viewer page');
    found.on('close', () => console.log('  (the page closed)'));
    await found.waitForFunction(() => !!globalThis.__3dheat_engine && !!globalThis.__heat3dSoak?.salvos, null, { timeout: 120_000 });
    return found;
  };
  let page = await pageNow();
  const backend = await page.evaluate(() => globalThis.__3dheat_engine.live.backend);
  console.log(`app backend: ${backend}`);

  // Loaded as a user loads it: dropped on the view, then the load card's Load.
  await page.evaluate(() => {
    const i = document.createElement('input');
    i.type = 'file';
    i.id = 'probe-files';
    i.style.display = 'none';
    document.body.appendChild(i);
  });
  await page.setInputFiles('#probe-files', [FILE]);
  await page.evaluate(() => {
    const dt = new DataTransfer();
    for (const f of document.getElementById('probe-files').files) dt.items.add(f);
    document.querySelector('.stage')?.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  });
  await page.waitForFunction(() => document.querySelector('[data-testid=load-card-go]')?.disabled === false, null, { timeout: 120_000 });
  console.log('  dropped');
  await page.evaluate(() => document.querySelector('[data-testid=load-card-go]').click());
  for (const until = Date.now() + 600_000; ; ) {
    try {
      page = await pageNow();
      await page.waitForFunction(() => {
        const s = globalThis.__heat3dSoak.state();
        return s.rows > 0 && !s.loading && !document.querySelector('[data-testid=load-card-go]');
      }, null, { timeout: 600_000 });
      break;
    } catch (e) {
      if (Date.now() > until || !/closed/.test(String(e))) throw e;
    }
  }
  console.log('  loaded');
  page = await pageNow();
  await page.evaluate(() => globalThis.__heat3dSoak.setMode('team'));
  await sleep(4000);

  // The same stretch three times: a warm-up (the first play after a load takes half a second once), then without
  // the volleys and with every ship's.
  const play = async (scope) => {
    page = await pageNow();
    await page.evaluate(async (s) => {
      const h = globalThis.__heat3dSoak;
      await h.salvos(s);
      h.frameAll();
      h.play(false);
      h.seek(0.4);
    }, scope);
    await sleep(800);
    await page.evaluate(() => {
      globalThis.__heat3dSoak.health();
      globalThis.__heat3dSoak.play(true);
    });
    await sleep(8000);
    return page.evaluate(() => {
      const h = globalThis.__heat3dSoak;
      h.play(false);
      const x = h.health();
      return { frames: x.frames, p50: x.p50, p99: x.p99, max: x.maxGap, errors: x.errors };
    });
  };
  await play('off');
  const off = await play('off');
  const all = await play('all');
  console.log(JSON.stringify({ off, all }));
  const say = (f) => `p50 ${f.p50.toFixed(1)} ms, p99 ${f.p99.toFixed(1)} ms, max ${f.max.toFixed(1)} ms, ${f.frames} frames`;
  const ok = all.p99 <= off.p99 + 17 && all.max <= off.max + 34 && !all.errors.length;
  console.log(`${ok ? 'ok  ' : 'FAIL'} app frames with every ship's volleys (${say(all)}) against none (${say(off)})`);
  failed = !ok;
} catch (e) {
  console.log(`FAIL ${e.message}`);
  failed = true;
} finally {
  await stop();
}
process.exit(failed ? 1 : 0);
