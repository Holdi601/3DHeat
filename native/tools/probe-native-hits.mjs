/**
 * The vehicle-hit analysis (docs/vehicle-hits.md#in-the-app) in the built native app, hidden, driven over
 * WebView2's DevTools port the way a person drives it: the Vehicles tab, *Hits over many matches*, the files
 * picked. Reports hits, load time, the page's and the core's private bytes at their peak, how far free memory
 * fell, the panel's ceiling (*Room for hits*), and frame times (p50 / p99 / max) while the load runs and while
 * filters change on the most-hit vehicle.
 *
 *   node native/tools/probe-native-hits.mjs --list <files.txt> [--repeat 20] [--exe <3dheat-app.exe>]
 *        [--budget-gb 8] [--min-free-gb 6] [--out <folder>] [--expect-machine] [--max-page-gb 3]
 *        [--max-p99-ms 50] [--min-hits N]
 *
 * `--list` names the matches (a path a line; a local copy, never committed); `--repeat` picks the list that
 * many times over (after the first round every file comes from the page's cache: memory and frames at that many
 * matches). `--budget-gb` holds the load to a ceiling (it stands in for the machine's figure); without it the
 * panel's own figure applies. `--out` is where the app keeps its data (its own, never the user's; the cache
 * stays there between runs). The window is hidden and never takes the focus. `--min-free-gb` (6) guards the
 * machine: no load starts with less free, and the app is killed (result `aborted`) when free memory falls under it.
 *
 * Pass/fail (exit 1 on a fail): the load ends without an error, at most 1 % of the files fail, hits > 0 (or
 * `--min-hits`), no console error; `--expect-machine`: the panel's ceiling is the machine's (the core holds the
 * hits); `--max-page-gb`: the page's private bytes stay under it; `--max-p99-ms`: frames while filtering.
 *
 * Windows only (WebView2's DevTools port).
 */
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const flag = (name) => process.argv.includes(`--${name}`);
const target = process.env.CARGO_TARGET_DIR ?? resolve(import.meta.dirname, '..', 'target');
const exe = arg('exe', join(target, 'release', '3dheat-app.exe'));
const list = arg('list', null);
if (!list) throw new Error('--list is required');
const repeat = Number(arg('repeat', 1));
const budgetGb = arg('budget-gb', null);
const PORT = Number(arg('port', 9336));
const OUT = resolve(arg('out', join(process.env.TEMP ?? '.', 'heat3d-native-hits')));
const MIN_FREE = Number(arg('min-free-gb', 6)) * 2 ** 30;
const maxPageGb = arg('max-page-gb', null);
const maxP99 = arg('max-p99-ms', null);
const minHits = Number(arg('min-hits', 1));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const gb = (b) => (b / 2 ** 30).toFixed(2);

/** Private bytes of the app and of its biggest WebView2 renderer (the page), and free memory, from one PowerShell call. */
function memory(appPid) {
  const ps = `
$all = Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe' OR ProcessId=${appPid}" | Select-Object ProcessId,ParentProcessId,PrivatePageCount,CommandLine
$app = $all | Where-Object { $_.ProcessId -eq ${appPid} }
$browser = $all | Where-Object { $_.ParentProcessId -eq ${appPid} } | Select-Object -ExpandProperty ProcessId
$r = $all | Where-Object { $browser -contains $_.ParentProcessId -and $_.CommandLine -match 'type=renderer' } | Sort-Object PrivatePageCount -Descending | Select-Object -First 1
$web = ($all | Where-Object { $browser -contains $_.ProcessId -or $browser -contains $_.ParentProcessId } | Measure-Object PrivatePageCount -Sum).Sum
$free = [int64](Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory * 1024
@{ app = [int64]$app.PrivatePageCount; page = [int64]$r.PrivatePageCount; web = [int64]$web; free = $free } | ConvertTo-Json -Compress`;
  try {
    return JSON.parse(execFileSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8', windowsHide: true }));
  } catch {
    return null;
  }
}

/**
 * Every app process of this run: the app can start itself again after it was ended (its crash handling), so the
 * probe also ends those whose WebView2 uses this run's data folder (never another copy of the app).
 */
function killOurs() {
  const dir = join(OUT, 'webview2').replace(/'/g, "''");
  const ps = `
$w = Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" | Where-Object { $_.CommandLine -like '*${dir}*' }
$apps = $w | ForEach-Object { $_.ParentProcessId } | Sort-Object -Unique
foreach ($id in $apps) { $p = Get-Process -Id $id -ErrorAction SilentlyContinue; if ($p -and $p.Name -like '3dheat-app*') { Stop-Process -Id $id -Force } }`;
  try {
    execFileSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8', windowsHide: true });
  } catch {
    // Nothing left to end.
  }
}

const freeNow = () => Number(execFileSync('powershell', ['-NoProfile', '-Command', "(Get-Counter '\\Memory\\Available MBytes').CounterSamples.CookedValue"], { encoding: 'utf8', windowsHide: true }).trim()) * 2 ** 20;

const once = readFileSync(list, 'utf8').split(/\r?\n/).filter(Boolean);
const files = Array.from({ length: Math.max(1, repeat) }, () => once).flat();
if (freeNow() < MIN_FREE) {
  console.log(`not started: ${gb(freeNow())} GB free, under ${gb(MIN_FREE)} GB`);
  process.exit(1);
}
mkdirSync(OUT, { recursive: true });

const app = spawn(exe, [], {
  env: {
    ...process.env,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}`,
    HEAT3D_HIDDEN_WINDOW: '1',
    HEAT3D_DATA_DIR: join(OUT, 'data'),
    WEBVIEW2_USER_DATA_FOLDER: join(OUT, 'webview2'),
    APPDATA: join(OUT, 'appdata'),
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
app.stdout.on('data', (d) => (log += d));
app.stderr.on('data', (d) => (log += d));
const peak = { app: 0, page: 0, web: 0, freeMin: Infinity };
let base = null;
let sampling = true;
let aborted = false;
const sampler = (async () => {
  while (sampling) {
    const m = memory(app.pid);
    if (m) {
      base ??= m;
      peak.app = Math.max(peak.app, m.app ?? 0);
      peak.page = Math.max(peak.page, m.page ?? 0);
      peak.web = Math.max(peak.web, m.web ?? 0);
      peak.freeMin = Math.min(peak.freeMin, m.free ?? Infinity);
      if ((m.free ?? Infinity) < MIN_FREE && !aborted) {
        aborted = true;
        console.log(`ABORT: free memory ${gb(m.free)} GB, under ${gb(MIN_FREE)} GB`);
        app.kill();
      }
    }
    await sleep(500);
  }
})();

const fails = [];
const check = (ok, what) => {
  if (!ok) fails.push(what);
};
const result = { exe, files: files.length, distinct: once.length };
let browser;
try {
  for (const until = Date.now() + 120_000; !browser && Date.now() < until; ) {
    try {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
    } catch {
      await sleep(200);
    }
  }
  if (!browser) throw new Error(`no DevTools port: ${log}`);
  let page;
  for (let i = 0; i < 300 && !page; i++) {
    page = browser.contexts().flatMap((c) => c.pages()).find((p) => /tauri\.localhost|127\.0\.0\.1/.test(p.url()));
    if (!page) await sleep(100);
  }
  const errors = [];
  page.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
  page.on('crash', () => errors.push('page crashed'));
  await page.waitForFunction(() => !!globalThis.__3dheat_engine, null, { timeout: 120_000 });
  // English labels, whatever the system's language.
  await page.evaluate(() => localStorage.setItem('heat3d.language', 'en'));
  await page.reload();
  await page.waitForFunction(() => !!globalThis.__3dheat_engine, null, { timeout: 120_000 });
  await sleep(1500);
  const hook = await page.evaluate(() => typeof globalThis.__heat3dNative?.hits === 'function');
  result.hook = hook;

  // A first-start dialog (what's new, problem reports) closed as a person would.
  for (let k = 0; k < 5 && (await page.locator('.dialog-scrim').count()); k++) {
    await page.screenshot({ path: join(OUT, `dialog-${k}.png`) });
    await page.keyboard.press('Escape');
    await sleep(400);
    const close = page.locator('.dialog-scrim button', { hasText: /^(Not now|OK|Close|Later)$/ }).first();
    if ((await page.locator('.dialog-scrim').count()) && (await close.count())) await close.click().catch(() => {});
    await sleep(400);
  }
  // The Vehicles tab, the hit analysis, a hidden file input the probe fills (as the panel's own picker would).
  await page.locator('[data-usage="ws:vehicle"]').first().click();
  if (!(await page.locator('[data-vhits=enter]').count())) await page.getByText('Hits over many matches').first().click({ timeout: 60_000 });
  await page.locator('[data-vhits=enter]').first().click({ timeout: 30_000 });
  await page.waitForSelector('[data-vhits=files]', { state: 'attached', timeout: 30_000 });

  /** Frame intervals while `fn` runs: the view turns, so every frame draws. */
  const startFrames = () =>
    page.evaluate(() => {
      globalThis.__frames = [];
      globalThis.__measuring = true;
      let last = performance.now();
      const e = globalThis.__3dheat_engine;
      const tick = (now) => {
        globalThis.__frames.push(now - last);
        last = now;
        e.camera?.setOrientationDegrees?.(e.camera.yawDegrees + 0.2, e.camera.pitchDegrees);
        e.invalidate?.(1);
        if (globalThis.__measuring) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
  const stopFrames = () =>
    page.evaluate(() => {
      globalThis.__measuring = false;
      const t = globalThis.__frames.slice(5).sort((a, b) => a - b);
      return { n: t.length, p50: t[Math.floor(t.length * 0.5)], p99: t[Math.min(t.length - 1, Math.floor(t.length * 0.99))], max: t[t.length - 1] };
    });
  /** The panel's numbers: from the analysis's store where the app has the hook, else read off the panel. */
  const stats = () =>
    page.evaluate(async (hook) => {
      if (hook) {
        const m = await globalThis.__heat3dNative.hits();
        const s = m.useHitMass.getState();
        return { ...s.stats, facets: !!s.facets, error: s.error, result: !!s.result };
      }
      const txt = document.querySelector('[data-vhits=stats]')?.textContent ?? '';
      const num = (re) => Number((txt.match(re)?.[1] ?? '0').replace(/[^\d.]/g, ''));
      const done = txt.match(/([\d,.]+) of ([\d,.]+) files/);
      const running = !!document.querySelector('[data-vhits=stats]') && [...document.querySelectorAll('button')].some((b) => b.textContent === 'Stop');
      return {
        done: Number((done?.[1] ?? '0').replace(/\D/g, '')),
        files: Number((done?.[2] ?? '0').replace(/\D/g, '')),
        matches: num(/([\d,.]+) matches/),
        hits: num(/([\d,.]+) hits?\b/),
        bytesText: txt.match(/hits? · ([^·]+) ·/)?.[1]?.trim() ?? '',
        stopped: /memory ceiling|Memory is full/.test(document.body.textContent ?? '') ? 1 : 0,
        running,
        text: txt,
      };
    }, hook);

  if (budgetGb && hook) {
    // The ceiling given stands in for the machine's figure (a run that must not fill this machine).
    await page.evaluate(async (b) => {
      const m = await globalThis.__heat3dNative.hits();
      const real = m.loadHits;
      globalThis.__probeLoad = (f) => real(f, { budget: b });
    }, Number(budgetGb) * 2 ** 30);
  }
  await startFrames();
  const t0 = Date.now();
  const cdp = await page.context().newCDPSession(page);
  const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
  if (budgetGb && hook) {
    // A hidden input of the probe's own, its files handed to the hook's load with the ceiling.
    await page.evaluate(() => {
      const i = document.createElement('input');
      i.type = 'file';
      i.multiple = true;
      i.id = '__probe_hits';
      i.style.display = 'none';
      document.body.appendChild(i);
    });
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: (await cdp.send('DOM.getDocument')).root.nodeId, selector: '#__probe_hits' });
    await cdp.send('DOM.setFileInputFiles', { nodeId, files });
    await page.evaluate(async () => {
      const m = await globalThis.__heat3dNative.hits();
      void globalThis.__probeLoad(m.hitFilesOf([...document.getElementById('__probe_hits').files]));
    });
  } else {
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '[data-vhits=files]' });
    await cdp.send('DOM.setFileInputFiles', { nodeId, files });
  }
  let st;
  let lastDone = -1, lastMove = Date.now();
  for (;;) {
    if (aborted) throw new Error('aborted: free memory under the floor');
    st = await stats();
    if (st.error) throw new Error(st.error);
    if (st.files && !st.running && (st.done === st.files || st.stopped > 0) && (!hook || st.facets)) break;
    if (st.done !== lastDone) {
      lastDone = st.done;
      lastMove = Date.now();
    } else if (Date.now() - lastMove > 600_000) throw new Error(`stalled: ${JSON.stringify(st)}`);
    console.log(`  ${st.done} of ${st.files} files, ${st.hits} hits, ${st.bytes ? `${(st.bytes / 2 ** 20).toFixed(0)} MB` : st.bytesText}, page ${gb(peak.page)} GB, WebView2 ${gb(peak.web)} GB, core ${gb(peak.app)} GB, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
    await sleep(5000);
  }
  result.loadMs = Date.now() - t0;
  result.loadFrames = await stopFrames();
  result.stats = st;
  check(st.hits >= minHits, `hits ${st.hits} < ${minHits}`);
  check((st.failed ?? 0) <= Math.floor(st.files * 0.01), `${st.failed} files failed`);
  if (flag('expect-machine')) check(st.limitOf === 'machine' && st.core > 0, `ceiling not the machine's: ${st.limitOf} ${st.core}`);

  // The most-hit vehicle shown, then filters changed on it while the view turns.
  if (hook) {
    await page.waitForFunction(async () => !!(await globalThis.__heat3dNative.hits()).useHitMass.getState().result, null, { timeout: 300_000, polling: 500 });
    await startFrames();
    result.filters = await page.evaluate(async () => {
      const m = await globalThis.__heat3dNative.hits();
      const wait = async () => {
        const before = m.useHitMass.getState().result;
        const t = performance.now();
        for (let k = 0; k < 2400 && m.useHitMass.getState().result === before; k++) await new Promise((r) => setTimeout(r, 25));
        const ms = performance.now() - t;
        await new Promise((r) => setTimeout(r, 300));
        return Math.round(ms);
      };
      const s = m.useHitMass.getState();
      const out = { vehicle: s.vehicle, hits: s.result.hits, answers: [] };
      m.patchFilter({ results: ['penetration', 'critical', 'kill'] });
      out.answers.push(await wait());
      m.patchFilter({ results: null, calibre: [100, null] });
      out.answers.push(await wait());
      m.patchHits({ compare: { field: 'map', a: [s.facets.maps[0]?.[0] ?? ''], b: [s.facets.maps[1]?.[0] ?? ''] } });
      out.answers.push(await wait());
      m.patchHits({ compare: null, filter: {} });
      out.answers.push(await wait());
      // Another vehicle: its hits paged from the core.
      const other = s.facets.vehicles[1]?.id;
      if (other) {
        m.patchHits({ vehicle: other });
        out.answers.push(await wait());
      }
      return out;
    });
    result.filterFrames = await stopFrames();
    if (maxP99) check(result.filterFrames.p99 <= Number(maxP99), `frames while filtering p99 ${result.filterFrames.p99.toFixed(1)} ms > ${maxP99}`);
  }
  await sleep(1000);
  result.errors = errors.slice(0, 5);
  check(errors.length === 0, `console errors: ${errors.slice(0, 3).join(' | ')}`);
} catch (e) {
  fails.push(String(e?.message ?? e));
} finally {
  sampling = false;
  await sampler;
  await browser?.close().catch(() => {});
  app.kill();
  await sleep(1500);
  killOurs();
}
result.memory = { pagePeak: peak.page, webviewPeak: peak.web, corePeak: peak.app, machineUsed: (base?.free ?? 0) - peak.freeMin, freeMin: peak.freeMin };
if (maxPageGb) check(peak.page <= Number(maxPageGb) * 2 ** 30, `page peak ${gb(peak.page)} GB > ${maxPageGb}`);
result.fails = fails;
const f = (x) => (x ? `p50 ${x.p50.toFixed(1)} p99 ${x.p99.toFixed(1)} max ${x.max.toFixed(1)} ms` : '-');
console.log(
  `${files.length} files: ${result.stats?.hits ?? '?'} hits, ${result.stats?.matches ?? '?'} matches, ${((result.loadMs ?? 0) / 1000).toFixed(1)} s, stopped ${result.stats?.stopped ?? '?'}, ceiling ${result.stats?.limit ? `${gb(result.stats.limit)} GB (${result.stats.limitOf})` : '?'}` +
    ` | page peak ${gb(peak.page)} GB (all WebView2 ${gb(peak.web)} GB), core peak ${gb(peak.app)} GB, machine ${gb(result.memory.machineUsed)} GB used` +
    ` | frames loading ${f(result.loadFrames)}, filtering ${f(result.filterFrames)}${result.filters ? ` (answers ${result.filters.answers.join(', ')} ms on ${result.filters.hits} hits)` : ''}`,
);
writeFileSync(join(OUT, 'probe-native-hits.json'), JSON.stringify(result, null, 1));
console.log(fails.length ? `FAIL ${fails.join('; ')}` : 'PASS');
process.exit(fails.length ? 1 : 0);
