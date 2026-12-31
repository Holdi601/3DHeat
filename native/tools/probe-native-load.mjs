/**
 * How fast and how large a load the native app takes, and how smooth it is there.
 *
 *   node native/tools/probe-native-load.mjs --dir <rowceiling folder> --rows 100,400 [--path core|page]
 *                                           [--exe <3dheat-app.exe>] [--page-rows N] [--repeat 2]
 *   node native/tools/probe-native-load.mjs --list <files.txt> --matches 50,200 [--purpose moves] [--path core|page]
 *                                           [--profile <path>] [--heap-profile <path>] [--frames-ms 8000]
 *
 * `--list` loads real files instead (one path a line, the first N of them for each count in
 * `--matches`), mapped the way the app maps them on its own (`autoMap`), or for a purpose of the
 * load card (`--purpose kills|moves`). `--out` is where the app keeps its data for the run (its own,
 * never the user's); the window is hidden and never takes the focus. `--min-free-gb` (6) guards the
 * machine: a load is not started with less memory free, and is stopped (the app killed, the result
 * `aborted`) when free memory falls under it.
 *
 * Starts the built app once per load, picks the row-ceiling tables (`tools/probe-row-ceiling.mjs`
 * writes them; more files are made by hard links when a load needs them) the way a person picks
 * files, and loads them with the probe's mapping: positions, time, a player and a team, the
 * measures left to be read when asked. `--path core` (the default) is the app's own path - the
 * core builds the dataset and the engine takes its chunks; `--path page` switches that off
 * (`heat3d.nativeBuild`), so the page builds as in Stage 2a; `--path blocks-off` builds only the
 * formats the core does not read itself (CSV, Tacview, OCAP, ...) in the page, as before FB12-D1
 * (`heat3d.blockBuild`). Reports, per load:
 *
 *   loadMs     from the load's start until every row is on the GPU (or dropped by the budget)
 *   buildMs    the core's build, as the page waited for it; columnsMs taking the columns over
 *   page       the WebView2 renderer's private bytes, peak (sampled every 250 ms) and after
 *   core       the app process's private bytes, peak and after
 *   machine    how far free memory fell during the load: shared memory (the columns both the
 *              core and the page see) is in neither process's private bytes, but is in this
 *   frames     p50 / p99 / max frame time over 8 s (`--frames-ms`) of camera motion with the timeline playing;
 *              `--profile` records the page's CPU over them and prints the functions that took most
 *   heap       the page's JavaScript heap once loaded (after a collection) and its array buffers' bytes
 *
 * Windows only (WebView2's DevTools port).
 */
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, linkSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from '../../tools/browser-guard.mjs';
import { SourceMapConsumer } from 'source-map-js';
import { ownAppEnv, RELAY_OFF } from '../../tools/own-app-env.mjs';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const target = process.env.CARGO_TARGET_DIR ?? resolve(import.meta.dirname, '..', 'target');
const exe = arg('exe', join(target, 'release', '3dheat-app.exe'));
const dir = arg('dir', null);
const list = arg('list', null);
const loads = list ? String(arg('matches', '10')).split(',').map(Number) : String(arg('rows', '100')).split(',').map((r) => Number(r) * 1e6);
const path = arg('path', 'core');
const pageRows = Number(arg('page-rows', 0));
const repeat = Number(arg('repeat', 1));
const PORT = Number(arg('port', 9335));
const PER_FILE = 10_000_000;
const purpose = arg('purpose', null);
const OUT = resolve(arg('out', join(process.env.TEMP ?? '.', 'heat3d-native-load')));
const MIN_FREE = Number(arg('min-free-gb', 6)) * 2 ** 30;
/** `--profile <path>`: a CPU profile of the page over the frames, written to <path>-<load>.cpuprofile, its top self times printed. */
const PROFILE = arg('profile', null);
const FRAMES_MS = Number(arg('frames-ms', 8000));
/**
 * `--show`: the window shown on the screen without taking the focus (SW_SHOWNOACTIVATE, SWP_NOACTIVATE), for
 * frame times a user sees: a hidden window's frames are paced by WebView2 at about 30 ms now and then
 * whatever is drawn (p99 33 ms at 240k rows as at 36.7M). Never while a game runs (checked by path).
 */
const SHOW = process.argv.includes('--show');
const GAME_PATHS = /steamapps|\\Games\\|Wargaming|Riot Games|Epic Games\\|ReadyOrNot|War Thunder/i;
const LAUNCHERS = /^(wgc|wgc_renderer_host|cef_subprocess|wargamingerrormonitor|errormonitor|EpicOnlineServicesUserHelper|EOSOverlayRenderer-Win64-Shipping|steam|steamwebhelper|RiotClientServices)$/i;
function gameRunning() {
  const out = execFileSync('powershell', ['-NoProfile', '-Command', 'Get-Process | ? { $_.Path } | % { $_.Name + "|" + $_.Path }'], { encoding: 'utf8', windowsHide: true });
  return out.split(/\r?\n/).map((l) => l.split('|')).find(([n, p]) => p && GAME_PATHS.test(p) && !LAUNCHERS.test(n)) ?? null;
}
function showWithoutFocus(pid) {
  const script = `
Add-Type -Name W -Namespace S -MemberDefinition '[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c); [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int cx, int cy, uint f); public delegate bool E(IntPtr h, IntPtr l); [DllImport("user32.dll")] public static extern bool EnumWindows(E e, IntPtr l); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p); [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint c);'
$n = 0
[S.W]::EnumWindows({ param($h, $l) $p = 0; [void][S.W]::GetWindowThreadProcessId($h, [ref]$p); if ($p -eq ${pid} -and [S.W]::GetWindow($h, 4) -eq [IntPtr]::Zero) { [void][S.W]::SetWindowPos($h, [IntPtr]::Zero, 40, 40, 0, 0, 0x0015); [void][S.W]::ShowWindow($h, 4); $script:n++ }; $true }, [IntPtr]::Zero) | Out-Null
$n`;
  return execFileSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8', windowsHide: true }).trim();
}
if (SHOW) {
  const game = gameRunning();
  if (game) throw new Error(`--show: a game runs (${game[0]}); measure hidden or later`);
}

/** `--settle-ms`: how long the page is left after the load before the frames are timed (0: at once, as a user would move). */
const SETTLE_MS = Number(arg('settle-ms', 0));

/** Stack positions in the bundle (`assets/index-*.js:line:col`) as source positions, from the build's source maps in `dist`. */
const maps = new Map();
function fromMap(text) {
  return String(text).replace(/(?:https?:\/\/[^\s()]*?)?\/assets\/([\w.-]+\.js):(\d+):(\d+)/g, (all, file, line, col) => {
    let m = maps.get(file);
    if (m === undefined) {
      const at = resolve(import.meta.dirname, '..', '..', 'dist', 'assets', `${file}.map`);
      m = existsSync(at) ? new SourceMapConsumer(JSON.parse(readFileSync(at, 'utf8'))) : null;
      maps.set(file, m);
    }
    const o = m?.originalPositionFor({ line: Number(line), column: Number(col) - 1 });
    return o?.source ? `${o.source.replace(/^(\.\.\/)+/, '')}:${o.line}` : all;
  });
}

/** `--heap-profile <path>`: a sampling heap profile of the page over the load, written to <path>-<load>.heapprofile, the sites holding most printed. */
const HEAP_PROFILE = arg('heap-profile', null);

/** Where the bytes still held after a load were allocated (`HeapProfiler.getSamplingProfile`), largest first, in MB. */
function topHeld(prof, n) {
  const by = new Map();
  const walk = (node, stack) => {
    const f = node.callFrame;
    const here = `${f.functionName || '(anonymous)'} ${f.url.split('/').pop()}:${f.lineNumber + 1}`;
    const path = [...stack, here].slice(-3).join(' < ');
    if (node.selfSize) by.set(path, (by.get(path) ?? 0) + node.selfSize);
    for (const c of node.children ?? []) walk(c, f.functionName || f.url ? [...stack, here] : stack);
  };
  walk(prof.head, []);
  return [...by.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, b]) => `${(b / 2 ** 20).toFixed(0)} MB ${k}`);
}

/** The functions that took the most time themselves in a CPU profile (`Profiler.stop`), in ms. */
function topSelf(prof, n) {
  const by = new Map();
  const nodes = new Map(prof.nodes.map((x) => [x.id, x]));
  const dt = prof.timeDeltas ?? [];
  const total = new Map();
  prof.samples?.forEach((id, i) => total.set(id, (total.get(id) ?? 0) + (dt[i] ?? 0) / 1000));
  for (const [id, ms] of total) {
    const f = nodes.get(id)?.callFrame;
    if (!f) continue;
    const key = `${f.functionName || '(anonymous)'} ${f.url.split('/').pop()}:${f.lineNumber + 1}`;
    by.set(key, (by.get(key) ?? 0) + ms);
  }
  return [...by.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, ms]) => `${ms.toFixed(0)} ms ${k}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (!dir && !list) throw new Error('--dir or --list is required');

/** The table and as many hard links of it as `rows` needs. */
function files(rows) {
  const base = join(dir, `wide-${PER_FILE}-8.parquet`);
  if (!existsSync(base)) throw new Error(`no ${base}: run tools/probe-row-ceiling.mjs --dir ${dir} first`);
  const out = [];
  for (let i = 0; i < Math.ceil(rows / PER_FILE); i++) {
    const p = i === 0 ? base : join(dir, `wide-${PER_FILE}-8-${i}.parquet`);
    if (!existsSync(p)) linkSync(base, p);
    out.push(p);
  }
  return out;
}

/** Private bytes of the app and of its WebView2 renderers, from one PowerShell call. */
function memory(appPid) {
  const ps = `
$all = Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe' OR ProcessId=${appPid}" | Select-Object ProcessId,ParentProcessId,PrivatePageCount,WorkingSetSize,CommandLine
$app = $all | Where-Object { $_.ProcessId -eq ${appPid} }
$browser = $all | Where-Object { $_.ParentProcessId -eq ${appPid} } | Select-Object -ExpandProperty ProcessId
$r = $all | Where-Object { $browser -contains $_.ParentProcessId -and $_.CommandLine -match 'type=renderer' } | Sort-Object PrivatePageCount -Descending | Select-Object -First 1
$free = [int64](Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory * 1024
@{ app = [int64]$app.PrivatePageCount; appWs = [int64]$app.WorkingSetSize; page = [int64]$r.PrivatePageCount; pageWs = [int64]$r.WorkingSetSize; free = $free } | ConvertTo-Json -Compress`;
  try {
    return JSON.parse(execFileSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8' }));
  } catch {
    return null;
  }
}

async function attempt(rows) {
  const picked = list ? readFileSync(list, 'utf8').split(/\r?\n/).filter(Boolean).slice(0, rows) : files(rows);
  if (list && picked.length < rows) throw new Error(`${list} lists ${picked.length} files, not ${rows}`);
  const app = spawn(exe, [], {
    env: {
      ...ownAppEnv(OUT),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `${RELAY_OFF} --remote-debugging-port=${PORT}`,
      HEAT3D_HIDDEN_WINDOW: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  app.stdout.on('data', (d) => (log += d));
  app.stderr.on('data', (d) => (log += d));
  let browser;
  const peak = { app: 0, page: 0, appWs: 0, pageWs: 0, freeMin: Infinity };
  let sampling = true;
  let aborted = false;
  const sampler = (async () => {
    while (sampling) {
      const m = memory(app.pid);
      if (m) {
        for (const k of ['app', 'page', 'appWs', 'pageWs']) peak[k] = Math.max(peak[k], m[k] ?? 0);
        peak.freeMin = Math.min(peak.freeMin, m.free ?? Infinity);
        // The machine first: under the floor the load is stopped.
        if ((m.free ?? Infinity) < MIN_FREE && !aborted) {
          aborted = true;
          app.kill();
        }
      }
      await sleep(250);
    }
  })();
  try {
    // A loaded machine may take a minute to start the app and its WebView2.
    for (const until = Date.now() + 120_000; !browser && Date.now() < until; ) {
      try {
        // How much a load takes is the question here: it stops at MIN_FREE; this limit is for a runaway.
        browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`, { guardGb: 64 });
      } catch {
        await sleep(100);
      }
    }
    if (!browser) throw new Error(`no DevTools port: ${log}`);
    let page;
    for (let i = 0; i < 300 && !page; i++) {
      page = browser.contexts().flatMap((c) => c.pages()).find((p) => /tauri\.localhost|127\.0\.0\.1/.test(p.url()));
      if (!page) await sleep(100);
    }
    const errors = [];
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    page.on('crash', () => errors.push('page crashed'));
    await page.waitForFunction(() => !!globalThis.__heat3dNative && !!globalThis.__3dheat_engine, null, { timeout: 60_000 });
    if (SHOW) console.log(`  window shown without focus: ${showWithoutFocus(app.pid)} window(s)`);
    await page.evaluate(
      ([p, pr]) => {
        localStorage.setItem('heat3d.nativeBuild', p === 'page' ? 'off' : 'on');
        // `blocks-off`: Parquet in the core, every other format built in the page, as before FB12-D1.
        if (p === 'blocks-off') localStorage.setItem('heat3d.blockBuild', 'off');
        else localStorage.removeItem('heat3d.blockBuild');
        if (pr > 0) localStorage.setItem('heat3d.nativePageRows', String(pr));
        else localStorage.removeItem('heat3d.nativePageRows');
        const input = document.createElement('input');
        input.type = 'file';
        input.multiple = true;
        input.id = '__probe_files';
        input.style.display = 'none';
        document.body.appendChild(input);
      },
      [path, pageRows],
    );
    await sleep(1000);
    const before = memory(app.pid);
    const cdp = await page.context().newCDPSession(page);
    const { root } = await cdp.send('DOM.getDocument');
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#__probe_files' });
    await cdp.send('DOM.setFileInputFiles', { nodeId, files: picked });
    const extra = Array.from({ length: 8 }, (_, i) => `m${i}`);
    const mapping = {
      x: 'x',
      y: 'y',
      z: 'z',
      time: 'time',
      personId: 'player',
      teamId: 'team',
      extra: [],
      onDemand: extra,
      extraNumeric: Object.fromEntries(extra.map((c) => [c, true])),
      axes: { up: 'z', flipX: false, flipY: false, flipZ: false, scale: 1 },
    };
    // `--heap-profile`: V8's sampling heap profiler over the load; what is still held after it, by where it was made.
    const hp = HEAP_PROFILE ? await page.context().newCDPSession(page) : null;
    if (hp) await hp.send('HeapProfiler.enable').then(() => hp.send('HeapProfiler.startSampling', { samplingInterval: 1 << 16 }));
    const load = await page.evaluate(async ([m, purpose]) => {
      const t0 = performance.now();
      const files = [...document.getElementById('__probe_files').files];
      try {
        const r = await globalThis.__heat3dNative.loadFiles(files, 1, m ?? undefined, true, purpose ?? undefined);
        const eng = globalThis.__3dheat_engine;
        const until = performance.now() + 900_000;
        // Every row on the GPU: none still arriving, and the counts of this dataset, not the last.
        await new Promise((res) => setTimeout(res, 100));
        while (performance.now() < until && (eng.live.residentRows + eng.live.droppedRows < r.rows || globalThis.__heat3dNative.uploading())) await new Promise((res) => setTimeout(res, 20));
        return { ok: true, ...r, loadMs: performance.now() - t0, resident: eng.live.residentRows, dropped: eng.live.droppedRows, backend: eng.live.backend, stats: await globalThis.__heat3dNative.buildStats() };
      } catch (e) {
        return { ok: false, error: String(e?.message ?? e), loadMs: performance.now() - t0 };
      }
    }, [list ? null : mapping, purpose]);
    let held = null;
    if (hp) {
      await hp.send('HeapProfiler.collectGarbage').catch(() => {});
      const { profile: hprof } = await hp.send('HeapProfiler.getSamplingProfile');
      await hp.send('HeapProfiler.stopSampling').catch(() => {});
      writeFileSync(`${HEAP_PROFILE}-${rows}.heapprofile`, JSON.stringify(hprof));
      held = topHeld(hprof, 25);
      await hp.detach().catch(() => {});
    }
    const after = memory(app.pid);
    let frames = null;
    let heap = null;
    let profile = null;
    if (load.ok) {
      // The page's JavaScript heap once loaded (FB12-D1: what the page holds of a core-built load):
      // V8's own objects apart from the array buffers' memory.
      const rt = await page.context().newCDPSession(page);
      await rt.send('HeapProfiler.collectGarbage').catch(() => {});
      heap = await rt.send('Runtime.getHeapUsage').catch(() => null);
      // The dataset's own arrays in the page, by field (a buffer counted once): what of the array buffers is the rows.
      if (heap)
        heap.dataset = await page
          .evaluate(async () => {
            const d = (await globalThis.__heat3dNative.store()).getState().dataset;
            const seen = new Set();
            const out = {};
            const add = (k, v) => {
              if (!ArrayBuffer.isView(v) || seen.has(v.buffer)) return;
              seen.add(v.buffer);
              out[k] = (out[k] ?? 0) + v.buffer.byteLength;
            };
            for (const [k, v] of Object.entries(d ?? {})) add(k, v);
            for (const a of d?.attrs ?? []) add(`attr ${a.name}`, a.data);
            // What the page itself reads as its heap (the soak's `heapMB`), to compare with V8's own figure.
            return { rows: d?.count ?? 0, bytes: out, perfUsed: performance.memory?.usedJSHeapSize ?? null };
          })
          .catch(() => null);
      if (PROFILE) await rt.send('Profiler.enable').then(() => rt.send('Profiler.setSamplingInterval', { interval: 200 })).then(() => rt.send('Profiler.start'));
      frames = await page.evaluate(async ([ms, settle]) => {
        const eng = globalThis.__3dheat_engine;
        if (settle > 0) await new Promise((r) => setTimeout(r, settle));
        // The slice steps over 8 ms (`data/slices.ts`): those of the load and its settling, then those of the frames.
        const sl = globalThis.__heat3dSlices;
        const before = sl ? sl.long.splice(0) : [];
        await globalThis.__heat3dNative.play(true);
        // The engine's own work a frame (`frameWork`), apart from the display's pacing and the GPU.
        const w = eng.frameWork;
        const n0 = w?.n ?? 0;
        const dts = [];
        const vp = { gpu: [], rt: [] };
        let last = performance.now();
        const until = last + ms;
        while (performance.now() < until) {
          eng.camera.setOrientationDegrees(eng.camera.yawDegrees + 0.3, eng.camera.pitchDegrees);
          await new Promise((r) => requestAnimationFrame(r));
          const now = performance.now();
          dts.push(now - last);
          last = now;
          // The native viewport's side of the frame: its GPU time (smoothed) and the packet's round trip.
          const rr = eng.renderer;
          if (rr) {
            vp.gpu.push(rr.gpuFrameMs ?? NaN);
            vp.rt.push(rr.frameRoundTripMs ?? NaN);
          }
        }
        await globalThis.__heat3dNative.play(false);
        // The view's plain settings (what layers a load turned on), to tell two loads' frames apart.
        const state = (await globalThis.__heat3dNative.store()).getState();
        const flags = Object.fromEntries(Object.entries(state).filter(([, v]) => ['boolean', 'string', 'number'].includes(typeof v)));
        const s = dts.slice(30).sort((a, b) => a - b);
        const q = (p) => s[Math.min(s.length - 1, Math.floor(s.length * p))];
        const cpu = [];
        for (let i = n0 + 30; w && i < w.n && cpu.length < w.cpu.length; i++) cpu.push(w.cpu[i % w.cpu.length]);
        cpu.sort((a, b) => a - b);
        const c = (p) => (cpu.length ? cpu[Math.min(cpu.length - 1, Math.floor(cpu.length * p))] : null);
        // Frames that took more than one refresh: the display paces the window (60, 120, 144 Hz, or 30 Hz
        // while Windows throttles a hidden one), so the share of late frames compares runs, not the ms.
        const late = s.filter((x) => x > q(0.5) * 1.5).length / Math.max(1, s.length);
        return {
          n: s.length,
          late,
          p50: q(0.5),
          p99: q(0.99),
          max: s[s.length - 1],
          cpu: { p50: c(0.5), p99: c(0.99), max: cpu.length ? cpu[cpu.length - 1] : null },
          longSteps: { load: before, frames: sl ? sl.long.splice(0) : [] },
          flags,
          viewport: (() => {
            const qq = (a, p) => {
              const v = a.filter((x) => x === x).sort((x, y) => x - y);
              return v.length ? Math.round(v[Math.min(v.length - 1, Math.floor(v.length * p))] * 10) / 10 : null;
            };
            const st = globalThis.__3dheat_engine?.renderer;
            return {
              backend: eng.live?.backend ?? null,
              gpu: { p50: qq(vp.gpu, 0.5), p99: qq(vp.gpu, 0.99) },
              roundTrip: { p50: qq(vp.rt, 0.5), p99: qq(vp.rt, 0.99) },
              snapshot: st?.snap ?? null,
            };
          })(),
        };
      }, [FRAMES_MS, SETTLE_MS]);
      for (const k of ['load', 'frames']) for (const st of frames.longSteps[k]) st.at = fromMap(st.at);
      if (PROFILE) {
        const { profile: prof } = await rt.send('Profiler.stop');
        writeFileSync(`${PROFILE}-${rows}.cpuprofile`, JSON.stringify(prof));
        profile = topSelf(prof, 20);
      }
      await rt.detach().catch(() => {});
    }
    if (aborted) load.error = `aborted: free memory under ${MIN_FREE / 2 ** 30} GB`;
    return { rows, path, files: picked.length, load: aborted ? { ...load, ok: false } : load, frames, heap, profile, held, memory: { before, after, peak }, errors: errors.slice(0, 5) };
  } finally {
    sampling = false;
    await sampler;
    await browser?.close().catch(() => {});
    app.kill();
    await sleep(2000);
  }
}

const results = [];
for (const rows of loads) {
  for (let k = 0; k < repeat; k++) {
    const free = Number(execFileSync('powershell', ['-NoProfile', '-Command', "(Get-Counter '\\Memory\\Available MBytes').CounterSamples.CookedValue"], { encoding: 'utf8' }).trim());
    if (free * 2 ** 20 < MIN_FREE) {
      console.log(`${rows}: not started, ${free} MB free (under ${MIN_FREE / 2 ** 30} GB)`);
      continue;
    }
    if (SHOW && gameRunning()) {
      console.log(`${rows}: not started, a game runs (--show)`);
      continue;
    }
    const r = await attempt(rows);
    r.freeMbBefore = free;
    results.push(r);
    const gb = (b) => (b / 2 ** 30).toFixed(1);
    console.log(
      `${list ? `${rows} files` : `${rows / 1e6}M`} ${path}${purpose ? ` ${purpose}` : ''}: ${r.load.ok ? `${r.load.stats?.rows ?? '?'} core rows, ` : ''}`.trimEnd() +
        ` ${r.load.ok ? `${(r.load.loadMs / 1000).toFixed(1)} s, ${r.load.rows} page rows, resident ${r.load.resident} dropped ${r.load.dropped}` : `FAILED ${r.load.error}`}` +
        ` | page peak ${gb(r.memory.peak.page)} GB, core peak ${gb(r.memory.peak.app)} GB, machine ${gb((r.memory.before?.free ?? 0) - r.memory.peak.freeMin)} GB used at peak` +
        (r.frames ? ` | frames p50 ${r.frames.p50.toFixed(1)} p99 ${r.frames.p99.toFixed(1)} max ${r.frames.max.toFixed(1)} ms, ${(100 * (r.frames.late ?? 0)).toFixed(1)} % late` : '') +
        (r.frames?.cpu?.p99 != null ? ` (engine work p50 ${r.frames.cpu.p50.toFixed(1)} p99 ${r.frames.cpu.p99.toFixed(1)} max ${r.frames.cpu.max.toFixed(1)} ms)` : '') +
        (r.heap ? ` | JS heap ${gb(r.heap.usedSize)} GB, array buffers ${gb(r.heap.backingStorageSize ?? 0)} GB` : '') +
        (r.load.ok && r.load.stats?.rows ? ` | core ${Math.round(((r.memory.after?.app ?? 0) - (r.memory.before?.app ?? 0)) / r.load.stats.rows)} B/row held after` : ''),
    );
    if (r.heap?.dataset) {
      const b = Object.entries(r.heap.dataset.bytes).sort((x, y) => y[1] - x[1]);
      const sum = b.reduce((a, [, v]) => a + v, 0);
      console.log(`  performance.memory.usedJSHeapSize ${gb(r.heap.dataset.perfUsed ?? 0)} GB`);
      console.log(`  page dataset arrays ${gb(sum)} GB for ${r.heap.dataset.rows} page rows (${Math.round(sum / Math.max(1, r.heap.dataset.rows))} B/row): ${b.slice(0, 12).map(([k, v]) => `${k} ${(v / 2 ** 20).toFixed(0)} MB`).join(', ')}`);
    }
    if (r.held) console.log(`  page heap still held after the load, by where it was made:\n  ${r.held.join('\n  ')}`);
    if (r.profile) console.log(`  page CPU over the frames:\n  ${r.profile.join('\n  ')}`);
    if (r.frames?.viewport) {
      const v = r.frames.viewport;
      console.log(`  viewport (${v.backend}): GPU p50 ${v.gpu.p50} p99 ${v.gpu.p99} ms, packet round trip p50 ${v.roundTrip.p50} p99 ${v.roundTrip.p99} ms`);
    }
    for (const k of ['load', 'frames']) {
      const ls = r.frames?.longSteps?.[k] ?? [];
      if (ls.length) console.log(`  slice steps over 8 ms (${k}):\n  ${ls.map((x) => `${x.ms} ms ${x.at}`).join('\n  ')}`);
    }
  }
}
console.log(JSON.stringify(results, null, 1));
