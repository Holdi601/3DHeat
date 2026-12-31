/**
 * Figure flicker gate: the figures never vanish for a frame and come back.
 *
 * A match is loaded and played with its figures on, as a person would watch it, and every frame the
 * renderer draws is read back (`captureFrame`: the native viewport's own picture in the app, the
 * canvas in a browser). Each frame's figure pixels are counted: pixels far from the picture with the
 * figures off at the same camera (the ground, the sky and the grid stay; the figures are what
 * differs). Four parts, each a few hundred frames:
 *
 *   still     the camera still, the match playing
 *   line-up   the same, with the sides' line-up turned off and on again (`TeamPanel` "line up
 *             sides"): each switch is a new dataset of the same rows, sent to the renderer again (where
 *             the sides cannot be lined up, the same rows are handed over as a new dataset all the same)
 *   orbit     the camera turning round the match, playing
 *   pause     paused, then playing again
 *
 * A frame fails where the figures went and came back (`dips`): their pixels under half of the frame
 * before and back within four frames, or under a quarter and back within 300. Playback moves the
 * figures smoothly, so their pixel count changes by a few percent a frame; a figure set that is
 * dropped and drawn again changes it by far more.
 *
 * The figures placed by the GPU and those placed by the CPU are the same figures on the same frames: a part where the
 * GPU's draw under half the CPU's pixels fails too (`gpuShort`; 2026-12-22 the app's GPU drew 37 to the CPU's 30,000
 * and this gate only said it could not judge). And in the same poses: after the parts each run stops at one moment and
 * keeps that frame; figure by figure the GPU's silhouette must lie on the CPU's (`poseAgreement`; 2026-12-22 the GPU
 * drew every runner at figure size 3 in a split, the CPU upright). The gate runs at the team colour setting a new user
 * has; the ring under a person's feet is part of their silhouette on both paths (the GPU drew none until 2026-12-22,
 * and the CPU's rings alone took the agreement to 0.89).
 *
 * A third run has the unit models come late, as on a busy computer: the GPU's units are placed before their figures are
 * here (`MODEL_PATIENCE_MS`), and at the held moment they must stand as the CPU's all the same (2026-12-31: people whose
 * model came late stood stiff with no ring, at random; the check passed two of three such builds).
 *
 *   node tools/check-figure-flicker.mjs --target app --exe <3dheat-app.exe> [--hidden | --at x,y]
 *   node tools/check-figure-flicker.mjs --target webgl2|webgpu [--url http://127.0.0.1:5273/ | --serve] [--software]
 *     --serve               starts its own dev server (port 5287) instead of --url (CI: `native.yml`)
 *     --dir <folder>        where the synthetic match is written (default: .flicker-data beside the results)
 *     --out <folder>        results (flicker.json; --shots: the frames around each failure as PNG)
 *     --gpu-tracks on|off|both   the figures placed by the GPU, by the CPU, or each in turn (default both)
 *     --frames <n>          frames a part (default 180)
 *     --parts a,b           only these parts
 *     --late-models <ms>    how much later the unit models come in the third run (default 4000, 0: no such run)
 *     --browser <exe>       another Chromium than Playwright's own
 *     --shots               write the failing frames and their neighbours as PNG
 *
 * Exit 0: no frame lost its figures; 1: a frame did (printed with its part and number), or the GPU's
 * figures fell far short of the CPU's or stood otherwise; 2: the run could not judge (nothing drawn, no picture read back,
 * the app did not start). `update.ps1` keeps the last app build on 1 and on 2.
 *
 * Synthetic data only (`probe-capacity.mjs --write cs2 --rows 1`: 100 players, a million rows).
 * The app's run is the release gate `update.ps1` (the start folder) runs on a new build before
 * it replaces the user's; `--target webgl2 --software` runs anywhere (SwiftShader, no GPU).
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import { ownAppEnv, RELAY_OFF } from './own-app-env.mjs';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const has = (name) => process.argv.includes(`--${name}`);
const TARGET = arg('target', 'app');
const OUT = resolve(arg('out', 'flicker-results'));
const DIR = resolve(arg('dir', join(OUT, '..', '.flicker-data')));
const FRAMES = Number(arg('frames', 180));
const PARTS = String(arg('parts', 'still,line-up,orbit,pause')).split(',');
const TRACKS = arg('gpu-tracks', 'both') === 'both' ? ['on', 'off'] : [arg('gpu-tracks', 'both')];
const SHOTS = has('shots');
const LATE = Number(arg('late-models', 4000));
const HIDDEN = has('hidden');
const [AT_X, AT_Y] = String(arg('at', '0,0')).split(',').map((v) => Math.round(Number(v) || 0));
const W = 1280;
const H = 720;
const PORT = Number(arg('port', 9343));
let URL = arg('url', 'http://127.0.0.1:5273/');
const EXE = arg('exe', null);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- the match

const file = join(DIR, 'cap-cs2-1000000.parquet');
const MAPPING = { x: 'x', y: 'y', z: 'z', time: 'time', personId: 'player', teamId: 'team', extra: [], onDemand: [] };

// ---- the renderer

async function openApp(tag) {
  if (!EXE) throw new Error('--exe is required with --target app');
  // A folder of its own each run, cleared with retries: the last run's WebView2 may still hold its files a moment after
  // the app ended (2026-12-22: EPERM on the shared folder left the CPU's run unjudged).
  const data = join(DIR, `app-data-${tag}`);
  rmSync(data, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
  // The last run's app may still answer on the DevTools port a moment after it was told to end; connecting then found
  // its pages gone (2026-12-30: the CPU's run "Cannot read properties of undefined (reading 'waitForFunction')").
  for (const until = Date.now() + 30_000; Date.now() < until; ) {
    const busy = await fetch(`http://127.0.0.1:${PORT}/json/version`).then(
      () => true,
      () => false,
    );
    if (!busy) break;
    await sleep(500);
  }
  const app = spawn(EXE, [], {
    env: {
      ...ownAppEnv(data),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `${RELAY_OFF} --remote-debugging-port=${PORT}`,
      HEAT3D_HIDDEN_WINDOW: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  app.stdout.on('data', (d) => (log += d));
  app.stderr.on('data', (d) => (log += d));
  const { chromium } = await import('./browser-guard.mjs');
  let browser = null;
  for (const until = Date.now() + 120_000; !browser && Date.now() < until; ) {
    try {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
    } catch {
      await sleep(200);
    }
  }
  if (!browser) throw new Error(`no DevTools port: ${log.slice(-2000)}`);
  let page = null;
  for (let i = 0; i < 300 && !page; i++) {
    page = browser
      .contexts()
      .flatMap((c) => c.pages())
      .find((p) => /tauri\.localhost|127\.0\.0\.1/.test(p.url()));
    if (!page) await sleep(100);
  }
  if (!page) {
    await browser.close().catch(() => {});
    app.kill();
    throw Object.assign(new Error(`the app's page did not come up: ${log.slice(-1000)}`), { launch: true });
  }
  await page.waitForFunction(() => !!globalThis.__heat3dNative && !!globalThis.__3dheat_engine, null, { timeout: 90_000 });
  if (!HIDDEN) show(app.pid);
  return { page, close: async () => (await browser.close().catch(() => {}), app.kill(), await sleep(2000)), log: () => log };
}

/** The app's window shown where `--at` says, without taking the focus (`SWP_NOACTIVATE`, `SW_SHOWNOACTIVATE`). */
function show(pid) {
  execFileSync(
    'powershell',
    [
      '-NoProfile',
      '-Command',
      `Add-Type -Name W -Namespace S -MemberDefinition '[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c); [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int cx, int cy, uint f); public delegate bool E(IntPtr h, IntPtr l); [DllImport("user32.dll")] public static extern bool EnumWindows(E e, IntPtr l); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p); [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint c);'
[S.W]::EnumWindows({ param($h, $l) $p = 0; [void][S.W]::GetWindowThreadProcessId($h, [ref]$p); if ($p -eq ${pid} -and [S.W]::GetWindow($h, 4) -eq [IntPtr]::Zero) { [void][S.W]::SetWindowPos($h, [IntPtr]::Zero, ${AT_X}, ${AT_Y}, ${W}, ${H}, 0x0014); [void][S.W]::ShowWindow($h, 4) }; $true }, [IntPtr]::Zero) | Out-Null`,
    ],
    { windowsHide: true },
  );
}

async function openBrowser() {
  const { chromium } = await import('./browser-guard.mjs');
  const software = has('software');
  const args =
    TARGET === 'webgpu'
      ? ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', ...(software ? ['--use-webgpu-adapter=swiftshader', '--enable-features=Vulkan', '--disable-vulkan-surface'] : [])]
      : software
        ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']
        : ['--ignore-gpu-blocklist', '--enable-gpu'];
  const browser = await chromium.launch({ ...(arg('browser', null) ? { executablePath: arg('browser') } : { channel: 'chromium' }), args });
  const page = await browser.newPage({ viewport: { width: W, height: H } });
  await page.goto(`${URL}${URL.includes('?') ? '&' : '?'}backend=${TARGET}`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(globalThis.__3dheat_engine) && Boolean(globalThis.__3dheat), null, { timeout: 120_000 });
  return { page, close: () => browser.close().catch(() => {}), log: () => '' };
}

/** In the page: every answer of the unit models' workers is handed on `ms` later. */
function lateModels(ms) {
  const Real = globalThis.Worker;
  globalThis.__lateAnswers = 0;
  globalThis.__lateLast = 0;
  globalThis.Worker = class extends Real {
    constructor(url, o) {
      super(url, o);
      this.late = /modelWorker/i.test(String(url));
    }
    get onmessage() {
      return super.onmessage;
    }
    set onmessage(f) {
      const give = (e) => {
        globalThis.__lateAnswers++;
        globalThis.__lateLast = performance.now();
        f(e);
      };
      super.onmessage = this.late && f ? (e) => setTimeout(() => give(e), ms) : f;
    }
  };
}

async function load(page, late = 0) {
  if (late > 0) await page.evaluate(lateModels, late);
  await page.evaluate(() => {
    const i = document.createElement('input');
    i.type = 'file';
    i.id = '__flicker_file';
    i.style.display = 'none';
    document.body.appendChild(i);
  });
  const cdp = await page.context().newCDPSession(page);
  const { root } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#__flicker_file' });
  await cdp.send('DOM.setFileInputFiles', { nodeId, files: [file] });
  await cdp.detach().catch(() => {});
  return page.evaluate(async (m) => {
    const files = [...document.getElementById('__flicker_file').files];
    if (globalThis.__heat3dNative) await globalThis.__heat3dNative.loadFiles(files, 1, m, true);
    else {
      const { loader } = await import('/src/data/loader.ts');
      const { emptyColumnMapping } = await import('/src/state/types.ts');
      const st = globalThis.__3dheat.useStore.getState();
      const size = await loader.measure(files);
      st.setDataset(await loader.ingest(files, { ...emptyColumnMapping(), ...m }, [], 'flicker', 1, size.rows, undefined, { ram: st.budgets.ram }));
    }
    const eng = globalThis.__3dheat_engine;
    for (const until = performance.now() + 120_000; performance.now() < until && (eng.renderer.dataPending || eng.live.residentRows === 0); )
      await new Promise((r) => setTimeout(r, 50));
    return { rows: eng.live.residentRows, backend: eng.live.backend, gpu: eng.live.gpuName };
  }, MAPPING);
}

// ---- one run: the parts, each frame's figure pixels

/** In the page: sets the view up, then reads `frames` frames a part back and counts the figure pixels of each. */
async function runParts([parts, frames, gpuTracks, shots, still, held_tries, late]) {
  globalThis.__heat3dGpuTracks = gpuTracks === 'on';
  const eng = globalThis.__3dheat_engine;
  const useStore = globalThis.__heat3dNative ? await globalThis.__heat3dNative.store() : globalThis.__3dheat.useStore;
  const sides = globalThis.__heat3dNative ? await globalThis.__heat3dNative.teamSides() : await import('/src/data/teamSides.ts');
  const st = () => useStore.getState();
  const raf = () => new Promise((r) => requestAnimationFrame(r));
  const frame = async () => {
    await raf();
    return eng.captureFrame();
  };
  const d0 = st().dataset;
  const b = d0.bounds;
  const c = [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, (b.minZ + b.maxZ) / 2];
  const radius = Math.hypot(b.maxX - b.minX, b.maxY - b.minY, b.maxZ - b.minZ) / 2;
  const cam = eng.camera;
  const pose = (yaw, pitch, dist) => {
    cam.setOrientationDegrees(yaw, pitch);
    const f = cam.forward(cam.position.clone());
    cam.position.set(c[0] - f.x * dist, c[1] - f.y * dist, c[2] - f.z * dist);
    cam.moved = true;
  };
  const dist = radius * 0.9;
  st().setMode('team');
  st().patchTeam({ figures: true, trailSeconds: 0, figureScale: 3, showLookDirection: false });
  st().patchTimeline({ mode: 'play', playing: true, speed: 1 });
  st().seek(d0.timeRange[0] + 0.3 * (d0.timeRange[1] - d0.timeRange[0]));
  pose(20, -40, dist);
  for (let i = 0; i < 90; i++) await raf();
  // The picture without the figures at a pose: what is left when they are off.
  const background = async (yaw) => {
    st().patchTeam({ figures: false });
    pose(yaw, -40, dist);
    let f = null;
    for (let i = 0; i < 20; i++) f = await frame();
    st().patchTeam({ figures: true });
    for (let i = 0; i < 20; i++) await raf();
    return f;
  };
  const count = (f, bg) => {
    if (!f || !bg || f.width !== bg.width || f.height !== bg.height) return -1;
    const a = f.rgba;
    const z = bg.rgba;
    let n = 0;
    for (let i = 0; i < a.length; i += 4) {
      const dd = Math.abs(a[i] - z[i]) + Math.abs(a[i + 1] - z[i + 1]) + Math.abs(a[i + 2] - z[i + 2]);
      if (dd > 60) n++;
    }
    return n;
  };
  const out = {};
  const keep = {};
  let switches = 0;
  // The native viewport's units after each part: frames drawn from a held store, frames with none and what they waited
  // for (`nativeTracks.ts` undrawnWhy) - why a part drew no figures, in the log of an unattended update.
  const why = {};
  const placed = () => {
    const t = eng.renderer?.tracks;
    return t?.frames ? { frames: { ...t.frames }, why: { ...(t.undrawnWhy ?? {}) }, retables: t.retables ?? 0 } : null;
  };
  for (const part of parts) {
    const counts = [];
    const pics = [];
    if (part === 'orbit') {
      // The orbit's background a few degrees apart (the ground under the camera turns with it).
      const step = 0.5;
      const bgs = new Map();
      for (let k = 0; k < frames; k++) {
        const yaw = 20 + k * step;
        const key = Math.round(yaw / 10) * 10;
        if (!bgs.has(key)) bgs.set(key, await background(key));
        pose(key, -40, dist);
        const f = await frame();
        counts.push(count(f, bgs.get(key)));
        if (shots) pics.push(f);
      }
      pose(20, -40, dist);
    } else {
      const bg = await background(20);
      for (let k = 0; k < frames; k++) {
        if (part === 'line-up' && (k === Math.floor(frames / 3) || k === Math.floor((2 * frames) / 3))) {
          const d = st().dataset;
          const on = k === Math.floor((2 * frames) / 3);
          let next = on ? sides.lineUpSides(d) : (sides.withTeamSides(d, false)?.dataset ?? d);
          // Sides that cannot be lined up (no side of the map to number them by): the same rows as a new
          // dataset all the same, which is what a line-up hands the renderer (`setDataset` again).
          if (next === d) next = on ? d0 : { ...d };
          if (next !== d) {
            useStore.setState({ dataset: next });
            switches++;
          }
        }
        if (part === 'pause' && k === Math.floor(frames / 3)) st().patchTimeline({ playing: false });
        if (part === 'pause' && k === Math.floor((2 * frames) / 3)) st().patchTimeline({ playing: true });
        const f = await frame();
        counts.push(count(f, bg));
        if (shots) pics.push(f);
      }
    }
    out[part] = counts;
    why[part] = placed();
    if (shots) keep[part] = pics;
  }
  globalThis.__flickerPics = keep;
  // One moment held, its frame and figure pixels kept: the same in every run, for the poses (`poseAgreement`).
  let held = null;
  // Models that come late: all of them here, one worker's coming one after the other, each `late` ms after it is built.
  for (let i = 0; late > 0 && i < 180; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    if (globalThis.__lateAnswers && performance.now() - globalThis.__lateLast > 2 * late + 2000) break;
  }
  if (still) {
    if (st().dataset !== d0) useStore.setState({ dataset: d0 });
    st().patchTimeline({ playing: false });
    st().seek(d0.timeRange[0] + 0.3 * (d0.timeRange[1] - d0.timeRange[0]));
    pose(20, -40, dist);
    for (let i = 0; i < 150; i++) await raf();
    // Taken again where a frame was not read back or the window changed size between the two: a moment the gate
    // could not keep is the gate's failure, not the build's (`HELD_TRIES`).
    for (let tries = 0; tries < held_tries && !held; tries++) {
      const bg = await background(20);
      for (let i = 0; i < 30; i++) await raf();
      const f = await frame();
      if (f && bg && f.width === bg.width && f.height === bg.height) {
        const mask = new Uint8Array(f.width * f.height);
        for (let i = 0, p = 0; i < f.rgba.length; i += 4, p++)
          mask[p] = Math.abs(f.rgba[i] - bg.rgba[i]) + Math.abs(f.rgba[i + 1] - bg.rgba[i + 1]) + Math.abs(f.rgba[i + 2] - bg.rgba[i + 2]) > 60 ? 1 : 0;
        const b64 = (u8) => {
          let x = '';
          for (let i = 0; i < u8.length; i += 0x8000) x += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
          return btoa(x);
        };
        held = { width: f.width, height: f.height, mask: b64(mask), rgba: b64(new Uint8Array(f.rgba.buffer, f.rgba.byteOffset, f.rgba.byteLength)), tries: tries + 1 };
      }
    }
  }
  return { counts: out, switches, gpuTracks: !!eng.live.gpuTracks, held, why, lateAnswers: globalThis.__lateAnswers ?? 0 };
}

/**
 * The frames where the figures went and came back: the first frame of each time their pixels fell under half of the
 * frame before and came back to half of it within four frames (a blink), or fell under a quarter of it and came back
 * to a third within 300 frames (gone for a while: a store sent again, a dataset swapped). Figures that leave the view
 * for good, or a count that steps down and stays (the playhead elsewhere), are no flicker. -1: not read back.
 */
export function dips(counts, min = 200) {
  const bad = [];
  for (let i = 1; i < counts.length; i++) {
    const before = counts[i - 1];
    if (before < min || counts[i] < 0 || counts[i] >= 0.5 * before) continue;
    let trough = counts[i];
    for (let j = i + 1; j < Math.min(counts.length, i + 300); j++) {
      if (counts[j] < 0) continue;
      const blink = j - i <= 4 && counts[j] >= 0.5 * before;
      const gone = trough < 0.25 * before && counts[j] >= Math.max(min, before / 3);
      if (blink || gone) {
        bad.push(i);
        i = j;
        break;
      }
      trough = Math.min(trough, counts[j]);
    }
  }
  return bad;
}

/** The least share of the CPU's figure pixels the GPU's must reach on the same match, camera and frames. */
export const GPU_SHARE = 0.5;

/**
 * The parts where the figures placed by the GPU draw far fewer pixels than those placed by the CPU (under `GPU_SHARE`
 * of them): the same rows, camera and frames, so the two pictures hold the same figures (2026-12-22: in the app the
 * GPU's drew 37 pixels to the CPU's 30,000 and the gate only said it could not judge). `medians`: per tracks setting
 * (`on`: the GPU places, `off`: the CPU) the median figure pixels of each part. A part the CPU draws too few
 * figures in to judge (`min`) is left out; one the GPU did not run is too.
 */
export function gpuShort(medians, min = 200, share = GPU_SHARE) {
  const on = medians.on ?? {};
  const off = medians.off ?? {};
  return Object.keys(off).filter((part) => off[part] > min && part in on && on[part] < share * off[part]);
}

/** The least pixels a figure (a blob of either run's figure pixels) has to be compared by its silhouette. */
export const POSE_AREA = 40;
/** A figure whose silhouettes agree under this share stands otherwise on the GPU than on the CPU. */
export const POSE_POOR = 0.5;
/**
 * The least median agreement of the figures' silhouettes, and the most figures that may stand otherwise. The app's run
 * of 2026-12-22: 0.84 with 6 of 53 under 0.5 while the GPU drew its people running flat out, 0.96 with none once it
 * took their speed as the CPU does. People standing stiff with no ring: 0.90 to 0.92 with 2 or 3 of about 50, sound
 * runs 0.96 to 0.97 with none (2026-12-31): the limits lie between.
 */
export const POSE_MEDIAN = 0.94;
export const POSE_POOR_SHARE = 0.025;

/**
 * How well the figures placed by the GPU stand as those placed by the CPU on the same frame: `gpu` and `cpu` their
 * figure pixels (1 where a figure is), `width` x `height`. Each figure is a blob of the two together (4-connected,
 * `area` pixels at least, so figures standing apart are judged apart); its agreement is the share of either's pixels
 * that lie on or next to the other's: 1 the same silhouette, 0 drawn in one run only. Their walk may be at another
 * point of the stride (the GPU's starts where its keys do), which moves the legs a little; a runner in a split, a
 * figure lying where the other stands, takes half of it away. Returns the figures, the median agreement and how many
 * agree under `POSE_POOR`.
 */
export function poseAgreement(gpu, cpu, width, height, area = POSE_AREA) {
  const n = width * height;
  const seen = new Uint8Array(n);
  const near = (m, p) => {
    const x = p % width;
    const y = (p - x) / width;
    for (let dy = -1; dy <= 1; dy++) {
      const yy = y + dy;
      if (yy < 0 || yy >= height) continue;
      for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx;
        if (xx >= 0 && xx < width && m[yy * width + xx]) return true;
      }
    }
    return false;
  };
  const scores = [];
  const ious = [];
  const stack = [];
  for (let p0 = 0; p0 < n; p0++) {
    if (seen[p0] || !(gpu[p0] || cpu[p0])) continue;
    seen[p0] = 1;
    stack.push(p0);
    let size = 0;
    let both = 0;
    let all = 0;
    let overlap = 0;
    while (stack.length) {
      const p = stack.pop();
      size++;
      if (gpu[p] && cpu[p]) overlap++;
      if (gpu[p]) {
        all++;
        if (near(cpu, p)) both++;
      }
      if (cpu[p]) {
        all++;
        if (near(gpu, p)) both++;
      }
      const x = p % width;
      for (const q of [x > 0 ? p - 1 : -1, x + 1 < width ? p + 1 : -1, p - width, p + width])
        if (q >= 0 && q < n && !seen[q] && (gpu[q] || cpu[q])) {
          seen[q] = 1;
          stack.push(q);
        }
    }
    if (size >= area) {
      scores.push(both / all);
      ious.push(overlap / size);
    }
  }
  const median = (v) => (v.length ? [...v].sort((a, b) => a - b)[v.length >> 1] : 0);
  return { figures: scores.length, median: median(scores), iou: median(ious), poor: scores.filter((v) => v < POSE_POOR).length };
}

/** Whether `poseAgreement`'s answer passes: the figures stand as the CPU has them. */
/** Tries at the held moment in a run before its frame counts as not read back. */
export const HELD_TRIES = 3;

/**
 * The two runs' held masks on one size. The app's window may come up narrower in one run than the other (2026-12-23:
 * 1264 and 1108 px wide, both 864 high, and the update was left unjudged). The view's focal length follows its height
 * (a vertical field of view), so at the same height the narrower view is the middle of the wider one: the wider mask is
 * cut to it, its middle kept. Different heights see the match at different sizes: null.
 */
export function alignHeld(a, b) {
  if (a.height !== b.height) return null;
  if (a.width === b.width) return { a: a.mask, b: b.mask, width: a.width, height: a.height, cropped: false };
  const w = Math.min(a.width, b.width);
  const cut = (m) => {
    if (m.width === w) return m.mask;
    const off = (m.width - w) >> 1;
    const out = new Uint8Array(w * m.height);
    for (let y = 0; y < m.height; y++) out.set(m.mask.subarray(y * m.width + off, y * m.width + off + w), y * w);
    return out;
  };
  return { a: cut(a), b: cut(b), width: w, height: a.height, cropped: true };
}

export function posesAgree(r) {
  return r.median >= POSE_MEDIAN && r.poor <= POSE_POOR_SHARE * r.figures;
}

function png(path, f) {
  const row = f.width * 4 + 1;
  const raw = Buffer.alloc(row * f.height);
  for (let y = 0; y < f.height; y++) Buffer.from(f.rgba.buffer, f.rgba.byteOffset + y * f.width * 4, f.width * 4).copy(raw, y * row + 1);
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(f.width, 0);
  ihdr.writeUInt32BE(f.height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  writeFileSync(path, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
}

// ---- the run

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  mkdirSync(OUT, { recursive: true });
  mkdirSync(DIR, { recursive: true });
  if (!existsSync(file))
    execFileSync(process.execPath, [join(import.meta.dirname, 'probe-capacity.mjs'), '--dir', DIR, '--write', 'cs2', '--rows', '1'], { stdio: 'inherit' });
  if (has('serve') && TARGET !== 'app') {
    const port = 5287;
    URL = `http://127.0.0.1:${port}/`;
    const server = spawn(process.execPath, [join(import.meta.dirname, '..', 'node_modules', 'vite', 'bin', 'vite.js'), '--port', String(port), '--strictPort', '--host', '127.0.0.1'], {
      cwd: join(import.meta.dirname, '..'),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let log = '';
    server.stdout.on('data', (b) => (log += b));
    server.stderr.on('data', (b) => (log += b));
    process.on('exit', () => server.exitCode === null && server.kill());
    for (const until = Date.now() + 90_000; ; ) {
      try {
        if ((await fetch(URL)).ok) break;
      } catch {}
      if (Date.now() > until || server.exitCode !== null) {
        console.log(`dev server on ${port} did not start:\n${log}`);
        process.exit(2);
      }
      await sleep(300);
    }
  }
  let failed = 0;
  let unjudged = 0;
  const results = [];
  /** Per tracks setting, each part's median figure pixels and whether it was left unjudged (`gpuShort`). */
  const medians = {};
  const unjudgedParts = {};
  /** Per tracks setting, the held moment's figure pixels (`poseAgreement`). */
  const held = {};
  // The runs: the GPU's, the CPU's, and the GPU's with the models late, whose held moment alone is looked at.
  const late = LATE > 0 && TRACKS.length > 1;
  for (const tracks of [...TRACKS, ...(late ? ['late'] : [])]) {
    const parts = tracks === 'late' ? [] : PARTS;
    let r = null;
    try {
      // A start that never showed its page is started once more: that judges nothing, the parts below still do.
      r = TARGET === 'app' ? await openApp(tracks).catch((e) => (e?.launch ? (sleep(3000).then(() => openApp(`${tracks}-again`))) : Promise.reject(e))) : await openBrowser();
      const loaded = await load(r.page, tracks === 'late' ? LATE : 0);
      console.log(`${TARGET} (${loaded.backend}, ${loaded.gpu}), ${loaded.rows} rows, figures placed by the ${tracks === 'off' ? 'CPU' : 'GPU'}${tracks === 'late' ? `, their models ${LATE} ms late` : ''}`);
      const run = await r.page.evaluate(runParts, [parts, FRAMES, tracks === 'off' ? 'off' : 'on', SHOTS, TRACKS.length > 1, HELD_TRIES, tracks === 'late' ? LATE : 0]);
      if (tracks === 'late' && !run.lateAnswers) throw new Error('no unit model came from a worker: nothing came late');
      if (run.held) {
        const h = run.held;
        held[tracks] = { width: h.width, height: h.height, mask: new Uint8Array(Buffer.from(h.mask, 'base64')) };
        png(join(OUT, `pose-${{ on: 'gpu', off: 'cpu', late: 'gpu-late' }[tracks]}.png`), { width: h.width, height: h.height, rgba: new Uint8Array(Buffer.from(h.rgba, 'base64')) });
      }
      if (parts.includes('line-up')) console.log(`  the line-up switched the dataset ${run.switches} time(s)`);
      if (SHOTS) {
        mkdirSync(OUT, { recursive: true });
        const f = await r.page.evaluate(() => {
          const x = Object.values(globalThis.__flickerPics ?? {})[0]?.[0];
          return x ? { width: x.width, height: x.height, rgba: Array.from(x.rgba) } : null;
        });
        if (f) png(join(OUT, `${tracks}-first.png`), { ...f, rgba: Uint8Array.from(f.rgba) });
      }
      for (const [part, counts] of Object.entries(run.counts)) {
        const shown = counts.filter((n) => n > 0);
        const bad = dips(counts);
        const none = counts.filter((n) => n < 0).length;
        const med = shown.length ? [...shown].sort((a, b) => a - b)[shown.length >> 1] : 0;
        const ok = bad.length === 0 && med > 200 && none < counts.length / 2;
        (medians[tracks] ??= {})[part] = none >= counts.length / 2 ? -1 : med;
        if (med <= 200 || none >= counts.length / 2) {
          unjudged++;
          (unjudgedParts[tracks] ??= new Set()).add(part);
        } else if (bad.length) failed++;
        console.log(
          `  ${ok ? 'ok  ' : med <= 200 || none >= counts.length / 2 ? '??  ' : 'FAIL'} ${part}: ${counts.length} frames, figure pixels median ${med}, min ${Math.min(...counts)}` +
            (bad.length ? `; lost at frames ${bad.slice(0, 12).join(', ')}${bad.length > 12 ? ` (+${bad.length - 12})` : ''}: ${bad.slice(0, 6).map((i) => `${counts[i - 1]}->${counts[i]}->${counts[i + 1]}`).join(', ')}` : '') +
            (none ? `; ${none} frames not read back` : ''),
        );
        if (!ok && run.why?.[part]) console.log(`       the viewport's units after it: ${JSON.stringify(run.why[part])}`);
        results.push({ target: TARGET, tracks, part, counts, dips: bad, placed: run.why?.[part] ?? null });
        if (SHOTS && bad.length) {
          const dir = join(OUT, `${tracks}-${part}`);
          mkdirSync(dir, { recursive: true });
          for (const i of bad.slice(0, 4))
            for (const k of [i - 1, i, i + 1]) {
              const f = await r.page.evaluate(([p, k]) => {
                const x = globalThis.__flickerPics?.[p]?.[k];
                return x ? { width: x.width, height: x.height, rgba: Array.from(x.rgba) } : null;
              }, [part, k]);
              if (f) png(join(dir, `frame-${k}.png`), { ...f, rgba: Uint8Array.from(f.rgba) });
            }
        }
      }
    } catch (e) {
      unjudged++;
      console.log(`  ??   ${tracks}: ${String(e?.message ?? e).slice(0, 600)}`);
    } finally {
      // An app's own complaints when a part went unjudged or failed: its log's error lines (device lost, validation).
      if (r && TARGET === 'app' && (unjudged || failed)) {
        const said = String(r.log() ?? '').split(/\r?\n/).filter((l) => /error|panic|lost|validation|refused/i.test(l));
        for (const l of said.slice(-8)) console.log(`       app: ${l.slice(0, 300)}`);
      }
      await r?.close();
    }
  }
  // The GPU's figures against the CPU's: far fewer pixels on the same frames is a failure, not a part left unjudged.
  const short = gpuShort(medians);
  for (const part of short) {
    console.log(`  FAIL ${part}: the figures placed by the GPU drew ${medians.on[part]} pixels, those placed by the CPU ${medians.off[part]} (under ${GPU_SHARE * 100} % of them)`);
    failed++;
    if (unjudgedParts.on?.has(part)) unjudged--;
  }
  // The same figures in the same poses: the held moment's silhouettes, figure by figure.
  for (const tracks of TRACKS.length > 1 ? ['on', ...(late ? ['late'] : [])] : []) {
    const part = tracks === 'late' ? 'poses, models late' : 'poses';
    const a = held[tracks];
    const b = held.off;
    const both = a && b ? alignHeld(a, b) : null;
    if (!both) {
      unjudged++;
      console.log(
        !a || !b
          ? `  ??   ${part}: the held moment was not read back in the ${!a && !b ? 'two runs' : !a ? "GPU's run" : "CPU's run"} (${HELD_TRIES} tries)`
          : `  ??   ${part}: the two runs' windows differ in height (${a.width}x${a.height}, ${b.width}x${b.height}): their views do not match`,
      );
      continue;
    }
    if (both.cropped) console.log(`  the two runs' windows were ${a.width} and ${b.width} px wide: both compared on the middle ${both.width} px`);
    const p = poseAgreement(both.a, both.b, both.width, both.height);
    const ok = posesAgree(p);
    if (!p.figures) unjudged++;
    else if (!ok) failed++;
    console.log(
      `  ${!p.figures ? '??  ' : ok ? 'ok  ' : 'FAIL'} ${part}: ${p.figures} figures, silhouettes of the GPU's on the CPU's: median ${p.median.toFixed(2)} (overlap ${p.iou.toFixed(2)}), ${p.poor} under ${POSE_POOR}` +
        ` (limits median ${POSE_MEDIAN}, at most ${POSE_POOR_SHARE * 100} % under; pose-gpu${tracks === 'late' ? '-late' : ''}.png, pose-cpu.png)`,
    );
    results.push({ target: TARGET, part, ...p });
  }
  writeFileSync(join(OUT, 'flicker.json'), JSON.stringify(results));
  console.log(failed ? `FAIL: figures vanished and came back, or the GPU drew far fewer or stood otherwise, in ${failed} part(s)` : unjudged ? `NOT JUDGED: ${unjudged} part(s) drew no figures or read nothing back` : 'ok: no frame lost its figures');
  process.exit(failed ? 1 : unjudged ? 2 : 0);
}
